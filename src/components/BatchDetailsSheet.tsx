import React, { useMemo, useState, useEffect } from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence, useDragControls } from "motion/react";
import {
  X,
  Layers,
  Calendar,
  Clock,
  Plus,
  Package,
  AlertTriangle,
  CheckCircle2,
  Sparkles,
  Edit2,
  Check,
} from "lucide-react";
import {
  DEFAULT_FROZEN_EXPIRY_DAYS,
  computeDefaultExpiryAt,
  formatBatchAgeLabel,
  formatBatchDateShort,
  formatStockWithUnits,
  fromDateInputValue,
  getExpiryStatus,
  normalizePackSize,
  normalizeStockBatches,
  normalizeUnitMode,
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
  onUpdateBatches?: (product: Product, nextBatches: StockBatch[]) => void;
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
  const springTx = useOptimizedTransition({ type: "spring", damping: 30, stiffness: 360 });
  const [editingBatchId, setEditingBatchId] = useState<string | null>(null);
  const [draftExpiryDate, setDraftExpiryDate] = useState<string>("");
  const [draftUseExpiry, setDraftUseExpiry] = useState<boolean>(true);
  const [draftLotNumber, setDraftLotNumber] = useState<string>("");

  useEffect(() => {
    if (!isOpen) {
      setEditingBatchId(null);
    }
  }, [isOpen, product?.id]);

  const { activeBatches, depletedBatches, unitSummary, unitMode, packSize, soonestExpiry } =
    useMemo(() => {
      if (!product) {
        return {
          activeBatches: [] as StockBatch[],
          depletedBatches: [] as StockBatch[],
          unitSummary: formatStockWithUnits(0),
          unitMode: "piece" as const,
          packSize: 1,
          soonestExpiry: null as ReturnType<typeof getExpiryStatus> | null,
        };
      }
      const uMode = normalizeUnitMode(product.unitMode, product.packSize);
      const pSize = uMode === "packet" ? normalizePackSize("packet", product.packSize) : 1;
      const totalStock = Math.max(0, Math.floor(Number(product.stock) || 0));
      const allBatches = normalizeStockBatches(product.stockBatches, totalStock);
      const active = allBatches.filter((b) => (b.remainingQty ?? 0) > 0);
      const depleted = (Array.isArray(product.stockBatches) ? product.stockBatches : []).filter(
        (b) => Number(b?.remainingQty ?? 0) <= 0
      );
      const expCandidates = active
        .map((b) => ({ b, status: getExpiryStatus(b.expiresAt) }))
        .filter((item) => item.status.hasExpiry)
        .sort((a, b) => a.status.daysLeft - b.status.daysLeft);

      return {
        activeBatches: active,
        depletedBatches: depleted,
        unitSummary: formatStockWithUnits(totalStock, uMode, pSize),
        unitMode: uMode,
        packSize: pSize,
        soonestExpiry: expCandidates[0]?.status ?? null,
      };
    }, [product]);

  if (typeof document === "undefined") return null;

  const badgeColors = (tone: "slate" | "emerald" | "amber" | "red") => {
    switch (tone) {
      case "red":
        return "bg-rose-500/15 text-rose-600 dark:text-rose-300 border-rose-500/30";
      case "amber":
        return "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30";
      case "emerald":
        return "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30";
      default:
        return "bg-slate-500/10 text-slate-600 dark:text-slate-300 border-slate-500/20";
    }
  };

  const categoryLabel =
    product?.category === "frozen"
      ? "Frozen"
      : product?.category === "cold drinks" || product?.category === "cold-drink"
        ? "Cold Drinks"
        : "Fresh";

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
          className="fixed inset-0 z-[10050] bg-slate-950/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <motion.div
            key="batch-sheet-panel"
            initial={perf ? { opacity: 0 } : { y: 48, opacity: 0, scale: 0.98 }}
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
            className="w-full sm:max-w-lg max-h-[88vh] flex flex-col rounded-t-[28px] sm:rounded-[28px] bg-white/95 dark:bg-slate-900/95 backdrop-blur-2xl border border-slate-200/80 dark:border-white/10 shadow-2xl overflow-hidden"
          >
            {/* Mobile Drag Handle */}
            <div
              onPointerDown={(e) => !perf && dragControls.start(e)}
              className="flex justify-center pt-3 pb-1.5 cursor-grab active:cursor-grabbing touch-none sm:hidden"
            >
              <div className="w-10 h-1.5 rounded-full bg-slate-300 dark:bg-slate-700" />
            </div>

            {/* Header */}
            <div className="px-5 pt-3 pb-4 border-b border-slate-200/70 dark:border-white/10 flex items-center gap-3.5">
              <div className="w-12 h-12 rounded-2xl overflow-hidden bg-slate-100 dark:bg-slate-800 border border-slate-200/80 dark:border-white/10 shrink-0">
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
                <div className="mt-1 flex items-center gap-2 flex-wrap text-xs text-slate-500 dark:text-slate-400">
                  <span className="inline-flex items-center gap-1 font-medium text-slate-700 dark:text-slate-200">
                    <Layers className="w-3.5 h-3.5 text-indigo-500" />
                    FIFO Lot Ledger
                  </span>
                  {unitMode === "packet" && (
                    <span className="px-2 py-0.5 rounded-md bg-violet-500/12 text-violet-700 dark:text-violet-300 font-semibold text-[11px] border border-violet-500/20">
                      1 pkt = {packSize} pcs
                    </span>
                  )}
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  triggerHaptic("light");
                  onClose();
                }}
                className="w-9 h-9 rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 flex items-center justify-center text-slate-600 dark:text-slate-300 transition-colors"
                aria-label="Close batch ledger"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* KPI Summary Row */}
            <div className="px-5 py-3 grid grid-cols-3 gap-2.5 bg-slate-50/80 dark:bg-slate-950/40 border-b border-slate-200/70 dark:border-white/10">
              <div className="rounded-2xl p-2.5 bg-white dark:bg-slate-900/90 border border-slate-200/80 dark:border-white/10">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  In Stock
                </div>
                <div className="mt-0.5 text-sm font-bold text-slate-900 dark:text-white truncate">
                  {unitSummary.primary}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  {unitMode === "packet" ? unitSummary.secondary : `${product.stock} total`}
                </div>
              </div>

              <div className="rounded-2xl p-2.5 bg-white dark:bg-slate-900/90 border border-slate-200/80 dark:border-white/10">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Active Lots
                </div>
                <div className="mt-0.5 text-sm font-bold text-indigo-600 dark:text-indigo-300">
                  {activeBatches.length} {activeBatches.length === 1 ? "Lot" : "Lots"}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  {activeBatches[0] ? `Next: ${activeBatches[0].lotNumber}` : "Empty stock"}
                </div>
              </div>

              <div className="rounded-2xl p-2.5 bg-white dark:bg-slate-900/90 border border-slate-200/80 dark:border-white/10">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Soonest Expiry
                </div>
                <div
                  className={`mt-0.5 text-sm font-bold truncate ${
                    soonestExpiry?.tone === "red"
                      ? "text-rose-600 dark:text-rose-400"
                      : soonestExpiry?.tone === "amber"
                        ? "text-amber-600 dark:text-amber-300"
                        : soonestExpiry?.tone === "emerald"
                          ? "text-emerald-600 dark:text-emerald-400"
                          : "text-slate-600 dark:text-slate-300"
                  }`}
                >
                  {soonestExpiry ? soonestExpiry.label : "No expiry"}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  {soonestExpiry?.hasExpiry && soonestExpiry.shortDate
                    ? soonestExpiry.shortDate
                    : String(product?.category || "").toLowerCase().trim() === "frozen"
                      ? "10-day std"
                      : "Optional date"}
                </div>
              </div>
            </div>

            {/* Batch List Body */}
            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3">
              {activeBatches.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-6 text-center">
                  <Package className="w-8 h-8 mx-auto text-slate-400 mb-2" />
                  <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                    No active stock batches yet
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    {String(product?.category || "").toLowerCase().trim() === "frozen"
                      ? "Add stock with a Lot Number, Added Date & standard 10-Day Frozen Expiry."
                      : "Add stock with a Lot Number, Added Date & custom Expiry Date."}
                  </p>
                </div>
              ) : (
                activeBatches.map((batch, idx) => {
                  const initial = Math.max(1, Number(batch.initialQty) || batch.remainingQty || 1);
                  const rem = Math.max(0, Number(batch.remainingQty) || 0);
                  const pct = Math.min(100, Math.max(4, Math.round((rem / initial) * 100)));
                  const batchUnitInfo = formatStockWithUnits(
                    rem,
                    unitMode,
                    normalizePackSize("packet", batch.packSize || packSize)
                  );
                  const expStatus = getExpiryStatus(batch.expiresAt);
                  const isNextOut = idx === 0;

                  return (
                    <div
                      key={batch.id || `${batch.lotNumber}_${idx}`}
                      className={`relative rounded-2xl p-3.5 border transition-all ${
                        isNextOut
                          ? "bg-gradient-to-br from-indigo-500/[0.07] via-white to-violet-500/[0.06] dark:from-indigo-500/15 dark:via-slate-900 dark:to-violet-500/10 border-indigo-400/50 dark:border-indigo-400/40 shadow-sm"
                          : "bg-white dark:bg-slate-800/50 border-slate-200/80 dark:border-white/10"
                      }`}
                    >
                      {/* Top row: Lot + FIFO tag + Expiry status */}
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="px-2.5 py-1 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 font-mono text-xs font-bold tracking-wide shadow-sm">
                            {batch.lotNumber}
                          </span>
                          {isNextOut && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-600 text-white text-[10px] font-bold uppercase tracking-wider">
                              <Sparkles className="w-2.5 h-2.5" />
                              Selling Next
                            </span>
                          )}
                        </div>

                        {batch.expiresAt ? (
                          <span
                            className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${badgeColors(
                              expStatus.tone
                            )}`}
                          >
                            {expStatus.tone === "red" || expStatus.tone === "amber" ? (
                              <AlertTriangle className="w-3 h-3" />
                            ) : (
                              <CheckCircle2 className="w-3 h-3" />
                            )}
                            {expStatus.label}
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-slate-500/10 text-slate-500 dark:text-slate-400 border border-slate-500/15">
                            No Expiry Set
                          </span>
                        )}
                      </div>

                      {/* Middle row: Quantities & dates */}
                      <div className="mt-2.5 flex items-baseline justify-between gap-3">
                        <div>
                          <span className="text-base font-bold text-slate-900 dark:text-white">
                            {batchUnitInfo.primary}
                          </span>
                          {unitMode === "packet" && (
                            <span className="ml-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">
                              ({rem} / {initial} pcs)
                            </span>
                          )}
                          {unitMode !== "packet" && (
                            <span className="ml-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">
                              / {initial} initial
                            </span>
                          )}
                        </div>
                        <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                          {pct}% left
                        </span>
                      </div>

                      {/* Progress Bar */}
                      <div className="mt-2 h-2 w-full rounded-full bg-slate-200/80 dark:bg-slate-700/70 overflow-hidden">
                        <motion.div
                          initial={{ width: 0 }}
                          animate={{ width: `${pct}%` }}
                          transition={{ duration: perf ? 0.1 : 0.45, ease: "easeOut" }}
                          className={`h-full rounded-full ${
                            expStatus.tone === "red"
                              ? "bg-gradient-to-r from-rose-500 to-red-500"
                              : expStatus.tone === "amber"
                                ? "bg-gradient-to-r from-amber-500 to-orange-500"
                                : "bg-gradient-to-r from-indigo-500 via-violet-500 to-emerald-500"
                          }`}
                        />
                      </div>

                      {/* Bottom Dates + Inline Expiry Editor */}
                      <div className="mt-2.5 flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400 flex-wrap">
                        <span className="inline-flex items-center gap-1">
                          <Calendar className="w-3 h-3 text-slate-400" />
                          Added {formatBatchDateShort(batch.addedAt)} ·{" "}
                          {formatBatchAgeLabel(batch.addedAt)}
                        </span>
                        <div className="flex items-center gap-2">
                          {batch.expiresAt && (
                            <span className="inline-flex items-center gap-1 font-medium text-slate-600 dark:text-slate-300">
                              <Clock className="w-3 h-3 text-slate-400" />
                              Expires {expStatus.shortDate || formatBatchDateShort(batch.expiresAt)}
                            </span>
                          )}
                          {onUpdateBatches && editingBatchId !== batch.id && (
                            <button
                              type="button"
                              onClick={() => {
                                triggerHaptic("selection");
                                setEditingBatchId(batch.id);
                                setDraftLotNumber(batch.lotNumber);
                                const hasExp = Boolean(batch.expiresAt && batch.expiresAt > 0);
                                setDraftUseExpiry(hasExp);
                                setDraftExpiryDate(
                                  toDateInputValue(
                                    hasExp
                                      ? batch.expiresAt!
                                      : computeDefaultExpiryAt(
                                          batch.addedAt || Date.now(),
                                          DEFAULT_FROZEN_EXPIRY_DAYS
                                        )
                                  )
                                );
                              }}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-indigo-500/10 text-indigo-600 dark:text-indigo-300 font-semibold text-[10px] border border-indigo-500/20 hover:bg-indigo-500/20 transition-colors cursor-pointer"
                            >
                              <Edit2 className="w-2.5 h-2.5" />
                              {batch.expiresAt ? "Edit Date" : "Set Expiry"}
                            </button>
                          )}
                        </div>
                      </div>

                      {onUpdateBatches && editingBatchId === batch.id && (
                        <div className="mt-2.5 pt-2.5 border-t border-slate-200/70 dark:border-white/10 space-y-2">
                          <div className="grid grid-cols-2 gap-2">
                            <div>
                              <label className="block text-[9px] font-bold uppercase tracking-wider text-slate-400 mb-0.5">
                                Lot Number
                              </label>
                              <input
                                type="text"
                                value={draftLotNumber}
                                onChange={(e) => setDraftLotNumber(e.target.value.toUpperCase())}
                                className="glass-input w-full py-1 px-2 text-xs font-mono font-bold"
                              />
                            </div>
                            <div>
                              <div className="flex items-center justify-between mb-0.5">
                                <label className="text-[9px] font-bold uppercase tracking-wider text-slate-400">
                                  Expiry Date
                                </label>
                                <button
                                  type="button"
                                  onClick={() => setDraftUseExpiry((v) => !v)}
                                  className="text-[9px] font-bold text-indigo-500 cursor-pointer"
                                >
                                  {draftUseExpiry ? "Clear" : "Enable"}
                                </button>
                              </div>
                              {draftUseExpiry ? (
                                <input
                                  type="date"
                                  value={draftExpiryDate}
                                  onChange={(e) => setDraftExpiryDate(e.target.value)}
                                  className="glass-input w-full py-1 px-2 text-xs font-semibold [color-scheme:light] dark:[color-scheme:dark]"
                                />
                              ) : (
                                <div className="py-1 px-2 rounded-lg bg-slate-100 dark:bg-slate-800 text-[11px] text-slate-500 text-center">
                                  No expiry date
                                </div>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center justify-between gap-1.5 flex-wrap">
                            <div className="flex items-center gap-1">
                              {[3, 7, 10, 30].map((d) => (
                                <button
                                  key={d}
                                  type="button"
                                  onClick={() => {
                                    triggerHaptic("light");
                                    setDraftUseExpiry(true);
                                    setDraftExpiryDate(
                                      toDateInputValue(
                                        computeDefaultExpiryAt(batch.addedAt || Date.now(), d)
                                      )
                                    );
                                  }}
                                  className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 hover:bg-indigo-500/15 text-[10px] font-bold text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 cursor-pointer"
                                >
                                  +{d}d
                                </button>
                              ))}
                            </div>

                            <div className="flex items-center gap-1.5 ml-auto">
                              <button
                                type="button"
                                onClick={() => setEditingBatchId(null)}
                                className="px-2.5 py-1 rounded-lg text-[11px] font-semibold text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  triggerHaptic("success");
                                  const nextBatches = activeBatches.map((item) => {
                                    if (item.id !== batch.id) return { ...item };
                                    const copy: StockBatch = {
                                      ...item,
                                      lotNumber: draftLotNumber.trim() || item.lotNumber,
                                    };
                                    if (draftUseExpiry && draftExpiryDate) {
                                      copy.expiresAt = fromDateInputValue(
                                        draftExpiryDate,
                                        computeDefaultExpiryAt(
                                          item.addedAt || Date.now(),
                                          DEFAULT_FROZEN_EXPIRY_DAYS
                                        )
                                      );
                                    } else {
                                      delete copy.expiresAt;
                                    }
                                    return copy;
                                  });
                                  onUpdateBatches(product, nextBatches);
                                  setEditingBatchId(null);
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 text-white text-[11px] font-bold shadow-sm hover:bg-indigo-500 cursor-pointer"
                              >
                                <Check className="w-3 h-3" />
                                Save
                              </button>
                            </div>
                          </div>
                        </div>
                      )}

                      {batch.note && (
                        <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400 italic">
                          Note: {batch.note}
                        </p>
                      )}
                    </div>
                  );
                })
              )}

              {/* Depleted / Historical Lots */}
              {depletedBatches.length > 0 && (
                <div className="pt-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500 mb-2">
                    Sold Out Lots ({depletedBatches.length})
                  </div>
                  <div className="space-y-1.5">
                    {depletedBatches.slice(0, 5).map((b, i) => (
                      <div
                        key={b.id || `depleted_${i}`}
                        className="px-3 py-2 rounded-xl bg-slate-100/70 dark:bg-slate-800/35 border border-slate-200/50 dark:border-white/5 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400"
                      >
                        <span className="font-mono font-semibold">{b.lotNumber}</span>
                        <span>Added {formatBatchDateShort(b.addedAt)}</span>
                        <span className="px-2 py-0.5 rounded-full bg-slate-200/70 dark:bg-slate-700/70 text-[10px] font-semibold">
                          0 left
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Footer CTA */}
            <div className="px-5 py-3.5 border-t border-slate-200/70 dark:border-white/10 bg-white/90 dark:bg-slate-900/90 flex items-center gap-2.5 pb-[max(0.875rem,env(safe-area-inset-bottom))]">
              <button
                type="button"
                onClick={() => {
                  triggerHaptic("light");
                  onClose();
                }}
                className="px-4 py-2.5 rounded-2xl border border-slate-200 dark:border-white/10 text-sm font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                Close
              </button>
              {onAddBatch && (
                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic("medium");
                    onClose();
                    onAddBatch(product);
                  }}
                  className="flex-1 py-2.5 px-4 rounded-2xl bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-semibold text-sm shadow-lg shadow-indigo-500/25 flex items-center justify-center gap-2 transition-all active:scale-[0.98]"
                >
                  <Plus className="w-4 h-4" />
                  Add New Batch / Stock
                </button>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
}
