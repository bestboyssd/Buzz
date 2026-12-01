import React, { useState, useEffect } from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence, useDragControls } from "motion/react";
import {
  X,
  Layers,
  Calendar,
  Plus,
  Package,
  Sparkles,
  Check,
  Clock,
  ChevronDown,
  ChevronUp,
  ArrowRight,
} from "lucide-react";
import {
  DEFAULT_FROZEN_EXPIRY_DAYS,
  appendStockBatch,
  buildInitialStockBatchesForProduct,
  compareStockBatchesFefo,
  computeDefaultExpiryAt,
  createStockBatch,
  formatBatchDateShort,
  fromDateInputValue,
  getExpiryStatus,
  isFrozenCategory,
  normalizeStockBatches,
  toDateInputValue,
  type StockBatch,
} from "../lib/batchUtils";
import { isPerformanceModeEnabled, useOptimizedTransition } from "../lib/utils";
import { triggerHaptic } from "../lib/haptics";
import type { Product } from "../lib/ProductsContext";
import { ProductImagePlaceholder } from "./ProductImagePlaceholder";
import { getImageUrl } from "../lib/imageUtils";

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
  const springTx = useOptimizedTransition({
    type: "spring",
    damping: 30,
    stiffness: 360,
  });

  const isFrozen = isFrozenCategory(product?.category);
  const totalStock = Math.max(0, Math.floor(Number(product?.stock) || 0));

  const [trackEnabled, setTrackEnabled] = useState<boolean>(true);
  const [draftBatches, setDraftBatches] = useState<StockBatch[]>([]);
  const [editingBatchId, setEditingBatchId] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen || !product) return;
    const frozen = isFrozenCategory(product.category);
    const stock = Math.max(0, Math.floor(Number(product.stock) || 0));
    const existing = normalizeStockBatches(product.stockBatches, stock);
    const shouldTrack =
      frozen || Boolean(product.trackBatches) || existing.length > 0;
    setTrackEnabled(shouldTrack);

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
      if (
        frozen &&
        onUpdateBatches &&
        (!product.stockBatches || product.stockBatches.length === 0)
      ) {
        onUpdateBatches(product, seeded, true);
      }
    } else {
      setDraftBatches([]);
    }
  }, [isOpen, product?.id, product?.stock, product?.stockBatches]);

  if (typeof document === "undefined") return null;

  const categoryLabel = isFrozen
    ? "Frozen"
    : product?.category === "cold drinks" || product?.category === "cold-drink"
      ? "Cold Drinks"
      : "Fresh";

  const commitBatches = (nextList: StockBatch[], nextTrack = true) => {
    const sorted = [...nextList].sort(compareStockBatchesFefo);
    setDraftBatches(sorted);
    if (product && onUpdateBatches) {
      onUpdateBatches(product, nextTrack ? sorted : [], nextTrack);
    }
  };

  const handleToggleTrackForNonFrozen = () => {
    if (!product || isFrozen) return;
    triggerHaptic("selection");
    const nextTrack = !trackEnabled;
    setTrackEnabled(nextTrack);
    if (nextTrack && draftBatches.length === 0 && totalStock > 0) {
      const seeded = buildInitialStockBatchesForProduct(
        {
          id: product.id,
          name: product.name,
          category: product.category,
          unitMode: "piece",
          packSize: 1,
          trackBatches: true,
        },
        totalStock,
        {
          addedAt: Date.now(),
          expiresAt: computeDefaultExpiryAt(
            Date.now(),
            DEFAULT_FROZEN_EXPIRY_DAYS
          ),
          forceTrack: true,
        }
      ).stockBatches;
      commitBatches(seeded, true);
    } else {
      commitBatches(draftBatches, nextTrack);
    }
  };

  const handleAddedDateChange = (batchId: string, nextAddedStr: string) => {
    const nextAddedMs = fromDateInputValue(nextAddedStr, Date.now());
    const updated = draftBatches.map((b) => {
      if (b.id !== batchId) return b;
      const prevAddedMs = Number(b.addedAt) || Date.now();
      const prevExpMs = Number(b.expiresAt) || 0;
      const prevSpanDays =
        prevExpMs > 0
          ? Math.max(1, Math.round((prevExpMs - prevAddedMs) / 86400000))
          : DEFAULT_FROZEN_EXPIRY_DAYS;
      return {
        ...b,
        addedAt: nextAddedMs,
        ...(isFrozen || prevExpMs > 0
          ? {
              expiresAt: computeDefaultExpiryAt(
                nextAddedMs,
                isFrozen ? DEFAULT_FROZEN_EXPIRY_DAYS : prevSpanDays
              ),
            }
          : {}),
      };
    });
    commitBatches(updated, true);
  };

  const handleExpiryDateChange = (batchId: string, nextExpStr: string) => {
    const updated = draftBatches.map((b) => {
      if (b.id !== batchId) return b;
      if (!nextExpStr) {
        if (isFrozen) {
          return {
            ...b,
            expiresAt: computeDefaultExpiryAt(
              b.addedAt || Date.now(),
              DEFAULT_FROZEN_EXPIRY_DAYS
            ),
          };
        }
        const copy = { ...b };
        delete copy.expiresAt;
        return copy;
      }
      const nextExpMs = fromDateInputValue(
        nextExpStr,
        computeDefaultExpiryAt(
          b.addedAt || Date.now(),
          DEFAULT_FROZEN_EXPIRY_DAYS
        )
      );
      return {
        ...b,
        expiresAt: nextExpMs,
      };
    });
    commitBatches(updated, true);
  };

  const handleQuickSetDays = (batchId: string, days: number) => {
    triggerHaptic("light");
    const updated = draftBatches.map((b) => {
      if (b.id !== batchId) return b;
      const baseMs = Number(b.addedAt) || Date.now();
      return {
        ...b,
        expiresAt: computeDefaultExpiryAt(baseMs, days),
      };
    });
    commitBatches(updated, true);
  };

  return createPortal(
    <AnimatePresence>
      {isOpen && product && (
        <motion.div
          key="batch-sheet-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: perf ? 0.08 : 0.18 }}
          onClick={onClose}
          className="fixed inset-0 z-[10050] bg-slate-950/65 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <motion.div
            key="batch-sheet-panel"
            initial={
              perf ? { opacity: 0 } : { y: 48, opacity: 0, scale: 0.98 }
            }
            animate={{ y: 0, opacity: 1, scale: 1 }}
            exit={perf ? { opacity: 0 } : { y: 40, opacity: 0, scale: 0.98 }}
            transition={springTx}
            drag={perf ? false : "y"}
            dragControls={dragControls}
            dragListener={false}
            dragConstraints={{ top: 0, bottom: 260 }}
            dragElastic={{ top: 0, bottom: 0.25 }}
            onDragEnd={(_, info) => {
              if (info.offset.y > 90 || info.velocity.y > 500) {
                triggerHaptic("light");
                onClose();
              }
            }}
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-lg max-h-[88vh] flex flex-col rounded-t-[28px] sm:rounded-[28px] bg-white/95 dark:bg-[#101522]/98 backdrop-blur-2xl border border-slate-200/80 dark:border-white/10 shadow-2xl overflow-hidden"
          >
            {/* Mobile Drag Handle */}
            <div
              onPointerDown={(e) => !perf && dragControls.start(e)}
              className="flex justify-center pt-3 pb-1.5 cursor-grab active:cursor-grabbing touch-none sm:hidden"
            >
              <div className="w-10 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700" />
            </div>

            {/* Product Header */}
            <div className="px-5 pt-3 pb-3.5 border-b border-slate-200/70 dark:border-white/10 flex items-center gap-3.5">
              <div className="w-11 h-11 rounded-2xl overflow-hidden bg-slate-100 dark:bg-slate-800 border border-slate-200/80 dark:border-white/10 shrink-0">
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
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-base font-bold text-slate-900 dark:text-white truncate">
                    {product.name}
                  </h3>
                  <span className="px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider rounded-full bg-indigo-500/12 text-indigo-600 dark:text-indigo-300 border border-indigo-500/20">
                    {categoryLabel}
                  </span>
                </div>
                <div className="mt-0.5 flex items-center gap-2 flex-wrap text-xs text-slate-500 dark:text-slate-400">
                  <span className="font-mono font-bold text-slate-700 dark:text-slate-200">
                    {totalStock} in stock
                  </span>
                  <span>
                    · {draftBatches.length}{" "}
                    {draftBatches.length === 1 ? "batch" : "batches"}
                  </span>
                </div>
              </div>

              {!isFrozen && (
                <button
                  type="button"
                  role="switch"
                  aria-checked={trackEnabled}
                  onClick={handleToggleTrackForNonFrozen}
                  title="Enable batch tracking"
                  className={`relative inline-flex items-center w-10 h-5 rounded-full p-0.5 transition-colors cursor-pointer shrink-0 ${
                    trackEnabled
                      ? "bg-indigo-600"
                      : "bg-slate-300 dark:bg-slate-700"
                  }`}
                >
                  <span
                    className={`w-4 h-4 rounded-full bg-white shadow-sm transform transition-transform ${
                      trackEnabled ? "translate-x-5" : "translate-x-0"
                    }`}
                  />
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  triggerHaptic("light");
                  onClose();
                }}
                className="w-9 h-9 rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 flex items-center justify-center text-slate-600 dark:text-slate-300 transition-colors cursor-pointer"
                aria-label="Close batches sheet"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Part-by-Part Stock Breakdown List (Top to Bottom) */}
            <div className="flex-1 overflow-y-auto px-4 py-4 space-y-3">
              {/* Top Stock Split Bar */}
              {draftBatches.length > 0 && totalStock > 0 && (
                <div className="rounded-2xl p-3.5 bg-slate-50/90 dark:bg-slate-900/70 border border-slate-200/80 dark:border-white/10">
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <div className="flex items-center gap-1.5">
                      <Layers className="w-3.5 h-3.5 text-indigo-500" />
                      <span className="text-xs font-extrabold text-slate-800 dark:text-slate-100">
                        Stock Breakdown by Batch
                      </span>
                    </div>
                    <span className="text-[11px] font-mono font-bold text-indigo-600 dark:text-indigo-300">
                      {totalStock} total in stock
                    </span>
                  </div>

                  {/* Proportional Multi-Segment Bar */}
                  <div className="h-2.5 w-full rounded-full bg-slate-200/80 dark:bg-slate-800 overflow-hidden flex gap-0.5 p-0.5">
                    {draftBatches.map((b, idx) => {
                      const rem = Math.max(0, Number(b.remainingQty) || 0);
                      const pct =
                        totalStock > 0
                          ? Math.max(6, Math.round((rem / totalStock) * 100))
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
                          ? "bg-rose-500"
                          : st.hasExpiry && st.tone === "amber"
                            ? "bg-amber-500"
                            : idx === 0
                              ? "bg-indigo-500"
                              : idx % 2 === 1
                                ? "bg-cyan-500"
                                : "bg-emerald-500";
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

                  {/* Mini Legend of Parts */}
                  <div className="mt-2 flex items-center gap-2 flex-wrap">
                    {draftBatches.map((b, idx) => {
                      const rem = Math.max(0, Number(b.remainingQty) || 0);
                      return (
                        <span
                          key={b.id || idx}
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600 dark:text-slate-300 bg-white/80 dark:bg-slate-800/80 px-2 py-0.5 rounded-lg border border-slate-200/70 dark:border-white/10"
                        >
                          <span className="font-extrabold text-indigo-600 dark:text-indigo-400">
                            #{idx + 1}:
                          </span>
                          <span className="font-mono font-bold">{rem}</span>
                          <span className="text-slate-400 text-[10px]">
                            ({formatBatchDateShort(b.addedAt || Date.now())})
                          </span>
                        </span>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Vertical List of Batches (Part by Part, Top to Bottom) */}
              {!isFrozen && !trackEnabled ? (
                <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-5 text-center">
                  <Layers className="w-7 h-7 mx-auto text-slate-400 mb-2" />
                  <p className="text-xs font-bold text-slate-700 dark:text-slate-200">
                    Batch tracking is turned off for this item
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                    Turn on the switch in the header to track stock batches and
                    expiry dates part by part.
                  </p>
                </div>
              ) : draftBatches.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-6 text-center">
                  <Package className="w-7 h-7 mx-auto text-slate-400 mb-2" />
                  <p className="text-sm font-bold text-slate-700 dark:text-slate-200">
                    Out of stock — no active batches
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    Each time you add stock, a new batch will appear here with
                    its added date and expiry date.
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {draftBatches.map((batch, idx) => {
                    const rem = Math.max(0, Number(batch.remainingQty) || 0);
                    const init = Math.max(
                      rem,
                      Number(batch.initialQty) || rem
                    );
                    const soldFromBatch = Math.max(0, init - rem);
                    const remainPct =
                      init > 0 ? Math.min(100, Math.round((rem / init) * 100)) : 100;
                    const addedMs = Number(batch.addedAt) || Date.now();
                    const addedInputVal = toDateInputValue(addedMs);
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
                    const expInputVal =
                      resolvedExpMs > 0 ? toDateInputValue(resolvedExpMs) : "";
                    const expStatus = getExpiryStatus(resolvedExpMs);
                    const isEditingThis = editingBatchId === batch.id;

                    const statusBadgeCls =
                      expStatus.hasExpiry && expStatus.tone === "red"
                        ? "bg-rose-500/15 text-rose-600 dark:text-rose-300 border-rose-500/30"
                        : expStatus.hasExpiry && expStatus.tone === "amber"
                          ? "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30"
                          : "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/25";

                    return (
                      <div
                        key={batch.id || `batch_${idx}`}
                        className={`rounded-2xl border transition-all overflow-hidden ${
                          expStatus.hasExpiry && expStatus.tone === "red"
                            ? "bg-rose-500/[0.04] dark:bg-rose-500/[0.06] border-rose-500/30"
                            : expStatus.hasExpiry && expStatus.tone === "amber"
                              ? "bg-amber-500/[0.04] dark:bg-amber-500/[0.06] border-amber-500/30"
                              : "bg-slate-50/90 dark:bg-[#151b2b]/95 border-slate-200/80 dark:border-white/10"
                        }`}
                      >
                        <div className="p-3.5 space-y-3">
                          {/* Row 1: Batch Number + Selling First + Stock Quantity & Expiry Pill */}
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="inline-flex items-center justify-center px-2.5 py-1 rounded-xl bg-indigo-600 text-white text-xs font-extrabold tracking-tight shadow-xs">
                                Batch {idx + 1}
                              </span>
                              {idx === 0 && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border border-indigo-500/25 text-[10px] font-bold uppercase tracking-wider">
                                  <Sparkles className="w-2.5 h-2.5" />
                                  Selling First
                                </span>
                              )}
                            </div>

                            <div className="flex items-center gap-1.5">
                              <span className="px-2.5 py-1 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-white/10 font-mono text-xs font-extrabold text-slate-900 dark:text-white">
                                {rem} in stock
                              </span>
                              {expStatus.hasExpiry && (
                                <span
                                  className={`px-2.5 py-1 rounded-xl text-xs font-extrabold border ${statusBadgeCls}`}
                                >
                                  {expStatus.label}
                                </span>
                              )}
                            </div>
                          </div>

                          {/* Row 2: Side-by-Side Added Date vs Expiry Date Timeline Boxes */}
                          <div className="grid grid-cols-[1fr_auto_1fr] items-stretch gap-2">
                            {/* Left Box: When Added & How Many Added */}
                            <div className="rounded-xl p-2.5 bg-white/90 dark:bg-slate-900/85 border border-slate-200/70 dark:border-white/[0.07] flex flex-col justify-between">
                              <div className="flex items-center justify-between gap-1">
                                <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                                  Added On
                                </span>
                                <span className="text-[10px] font-bold text-indigo-600 dark:text-indigo-400 font-mono">
                                  +{init} added
                                </span>
                              </div>
                              <p className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white mt-1 leading-tight">
                                {formatBatchDate(addedMs)}
                              </p>
                              <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 mt-0.5">
                                {relativeAdded}
                                {soldFromBatch > 0
                                  ? ` · ${soldFromBatch} sold`
                                  : ""}
                              </p>
                            </div>

                            {/* Center Arrow */}
                            <div className="flex items-center justify-center text-slate-400 dark:text-slate-600 px-0.5">
                              <ArrowRight className="w-4 h-4" />
                            </div>

                            {/* Right Box: When Expiring */}
                            <div
                              className={`rounded-xl p-2.5 border flex flex-col justify-between ${
                                expStatus.hasExpiry && expStatus.tone === "red"
                                  ? "bg-rose-500/10 border-rose-500/25"
                                  : expStatus.hasExpiry &&
                                      expStatus.tone === "amber"
                                    ? "bg-amber-500/10 border-amber-500/25"
                                    : "bg-white/90 dark:bg-slate-900/85 border-slate-200/70 dark:border-white/[0.07]"
                              }`}
                            >
                              <div className="flex items-center justify-between gap-1">
                                <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                                  Expires On
                                </span>
                                <Clock className="w-3 h-3 text-slate-400" />
                              </div>
                              <p className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white mt-1 leading-tight">
                                {resolvedExpMs > 0
                                  ? formatBatchDate(resolvedExpMs)
                                  : "No expiry set"}
                              </p>
                              <p
                                className={`text-[11px] font-bold mt-0.5 ${
                                  expStatus.hasExpiry &&
                                  expStatus.tone === "red"
                                    ? "text-rose-600 dark:text-rose-300"
                                    : expStatus.hasExpiry &&
                                        expStatus.tone === "amber"
                                      ? "text-amber-700 dark:text-amber-300"
                                      : "text-emerald-600 dark:text-emerald-400"
                                }`}
                              >
                                {expStatus.hasExpiry
                                  ? expStatus.daysLeft < 0
                                    ? `Expired ${Math.abs(expStatus.daysLeft)}d ago`
                                    : expStatus.daysLeft === 0
                                      ? "Expires today"
                                      : `${expStatus.daysLeft} days remaining`
                                  : "Custom shelf life"}
                              </p>
                            </div>
                          </div>

                          {/* Row 3: Batch Remaining Progress + Edit Dates Toggle */}
                          <div className="flex items-center justify-between gap-3 pt-0.5">
                            <div className="flex-1 flex items-center gap-2 min-w-0">
                              <div className="flex-1 h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                                <div
                                  style={{ width: `${remainPct}%` }}
                                  className="h-full rounded-full bg-indigo-500 transition-all"
                                />
                              </div>
                              <span className="text-[11px] font-mono font-semibold text-slate-500 dark:text-slate-400 shrink-0">
                                {rem} of {init} left
                              </span>
                            </div>

                            <button
                              type="button"
                              onClick={() => {
                                triggerHaptic("light");
                                setEditingBatchId(
                                  isEditingThis ? null : batch.id
                                );
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold text-indigo-600 dark:text-indigo-300 hover:bg-indigo-500/10 border border-indigo-500/20 transition-colors cursor-pointer shrink-0"
                            >
                              <Calendar className="w-3 h-3" />
                              <span>
                                {isEditingThis ? "Hide dates" : "Change dates"}
                              </span>
                              {isEditingThis ? (
                                <ChevronUp className="w-3 h-3" />
                              ) : (
                                <ChevronDown className="w-3 h-3" />
                              )}
                            </button>
                          </div>

                          {/* Collapsible Date Editor for this specific Batch */}
                          {isEditingThis && (
                            <div className="pt-2.5 border-t border-slate-200/70 dark:border-white/10 space-y-2.5">
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                <div>
                                  <label className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">
                                    Added Date
                                  </label>
                                  <input
                                    type="date"
                                    value={addedInputVal}
                                    onChange={(e) =>
                                      handleAddedDateChange(
                                        batch.id,
                                        e.target.value
                                      )
                                    }
                                    className="glass-input w-full py-2 px-3 text-xs font-bold [color-scheme:light] dark:[color-scheme:dark]"
                                  />
                                </div>
                                <div>
                                  <label className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">
                                    Expiry Date
                                  </label>
                                  <input
                                    type="date"
                                    value={expInputVal}
                                    onChange={(e) =>
                                      handleExpiryDateChange(
                                        batch.id,
                                        e.target.value
                                      )
                                    }
                                    className="glass-input w-full py-2 px-3 text-xs font-bold [color-scheme:light] dark:[color-scheme:dark]"
                                  />
                                </div>
                              </div>

                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="text-[11px] font-semibold text-slate-400 mr-0.5">
                                  Quick expiry:
                                </span>
                                {(isFrozen
                                  ? [10, 7, 15, 30]
                                  : [3, 5, 7, 10, 30]
                                ).map((days) => {
                                  const targetIso = toDateInputValue(
                                    computeDefaultExpiryAt(addedMs, days)
                                  );
                                  const isSelected = expInputVal === targetIso;
                                  return (
                                    <button
                                      key={days}
                                      type="button"
                                      onClick={() =>
                                        handleQuickSetDays(batch.id, days)
                                      }
                                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                                        isSelected
                                          ? "bg-indigo-600 text-white border-indigo-500"
                                          : "bg-white dark:bg-slate-800/90 hover:bg-indigo-500/15 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700"
                                      }`}
                                    >
                                      +{days}d
                                      {days === 10 && isFrozen ? " Std" : ""}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Footer CTA */}
            <div className="px-4 py-3.5 border-t border-slate-200/70 dark:border-white/10 bg-white/90 dark:bg-slate-900/90 flex items-center gap-2.5 pb-[max(0.875rem,env(safe-area-inset-bottom))]">
              {onAddBatch && (
                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic("medium");
                    onClose();
                    onAddBatch(product);
                  }}
                  className="px-3.5 py-2.5 rounded-2xl border border-slate-200 dark:border-white/10 bg-slate-100/80 dark:bg-slate-800/80 hover:bg-slate-200/80 dark:hover:bg-slate-700/80 text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Stock Batch
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  triggerHaptic("success");
                  commitBatches(draftBatches, isFrozen ? true : trackEnabled);
                  onClose();
                }}
                className="flex-1 py-2.5 px-4 rounded-2xl bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-bold text-xs sm:text-sm shadow-lg shadow-indigo-500/25 flex items-center justify-center gap-1.5 transition-all active:scale-[0.98] cursor-pointer"
              >
                <Check className="w-4 h-4" />
                Done
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
}
