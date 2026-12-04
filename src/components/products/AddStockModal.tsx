import React, { useState } from "react";
import { motion, AnimatePresence, useDragControls } from "motion/react";
import {
  Package,
  X,
  AlertTriangle,
  Maximize2,
  Minimize2,
} from "lucide-react";
import {
  MAX_PRODUCT_STOCK,
  isPerformanceModeEnabled,
} from "../../lib/utils";
import {
  updateProduct,
  Product,
  logActivity,
} from "../../lib/firestoreHooks";
import { useGlobalProducts } from "../../lib/ProductsContext";
import { useAuth } from "../../lib/AuthContext";
import { triggerHaptic } from "../../lib/haptics";
import { getImageUrl, preloadProductImages } from "../../lib/imageUtils";
import { ProductImagePlaceholder } from "../ProductImagePlaceholder";
import { normalizeProductCategory } from "../../lib/geminiApi";
import {
  DEFAULT_FROZEN_EXPIRY_DAYS,
  addStockBatchToProduct,
  computeDefaultExpiryAt,
  formatBatchDateShort,
  fromDateInputValue,
  toDateInputValue,
} from "../../lib/batchUtils";
import { SHEET_BACKDROP_TRANSITION } from "./productSheetAnimations";

export function AddStockModal({
  onClose,
  products,
  initialProductId = null,
}: {
  onClose: () => void;
  products: Product[];
  initialProductId?: string | null;
}) {
  const { user } = useAuth();
  const { updateProductOptimistic } = useGlobalProducts("");
  const [selectedProducts, setSelectedProducts] = useState<Product[]>(() => {
    if (!initialProductId) return [];
    const found = products.find((p) => p.id === initialProductId);
    return found ? [found] : [];
  });
  const [amount, setAmount] = useState("10");
  const [inputUnit, setInputUnit] = useState<"packet" | "piece">("piece");
  const [recordBatch, setRecordBatch] = useState<boolean>(() => {
    if (!initialProductId) return false;
    const found = products.find((p) => p.id === initialProductId);
    const isFrozen = normalizeProductCategory(found?.category, found?.name) === "frozen";
    return Boolean(
      isFrozen ||
        found?.trackBatches ||
        (Array.isArray(found?.stockBatches) && found.stockBatches.length > 0)
    );
  });
  const [addedDate] = useState<string>(() => toDateInputValue(Date.now()));
  const [useExpiry, setUseExpiry] = useState<boolean>(true);
  const [expiryDate] = useState<string>(() =>
    toDateInputValue(computeDefaultExpiryAt(Date.now(), DEFAULT_FROZEN_EXPIRY_DAYS))
  );
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [pullState, setPullState] = useState<"half" | "full">("half");
  const [searchQuery, setSearchQuery] = useState("");
  const [, setIsMobile] = useState(false);
  const [stockError, setStockError] = useState("");
  const perfMode = isPerformanceModeEnabled();
  const stockDragControls = useDragControls();

  React.useEffect(() => {
    if (selectedProducts.length === 1) {
      const only = selectedProducts[0];
      const isFrozenSel = normalizeProductCategory(only.category, only.name) === "frozen";
      if (!isFrozenSel) setInputUnit("piece");
      const hasBatches =
        Boolean(only.trackBatches) ||
        (Array.isArray(only.stockBatches) && only.stockBatches.length > 0);
      if (isFrozenSel || hasBatches) {
        setRecordBatch(true);
        if (isFrozenSel) setUseExpiry(true);
      }
    } else if (selectedProducts.length > 1) {
      const anyFrozen = selectedProducts.some(
        (p) => normalizeProductCategory(p.category, p.name) === "frozen"
      );
      if (!anyFrozen) setInputUnit("piece");
      const anyTracked = selectedProducts.some(
        (p) => p.trackBatches || (Array.isArray(p.stockBatches) && p.stockBatches.length > 0)
      );
      if (anyFrozen || anyTracked) {
        setRecordBatch(true);
        if (anyFrozen) setUseExpiry(true);
      }
    }
  }, [selectedProducts]);

  React.useEffect(() => {
    preloadProductImages(products);
  }, [products]);

  React.useEffect(() => {
    const checkMobile = () => setIsMobile(window.innerWidth < 640);
    checkMobile();
    window.addEventListener("resize", checkMobile);
    return () => window.removeEventListener("resize", checkMobile);
  }, []);

  const filteredProducts = products.filter((p) =>
    p.name.toLowerCase().includes(searchQuery.toLowerCase())
  );

  const hasPacketSelection = false;

  const computePiecesToAddForProduct = (_product: Product, rawCount: number) => {
    return rawCount;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedProducts.length === 0 || !amount || isSubmitting) return;
    const rawAddedCount = parseInt(amount, 10);
    if (isNaN(rawAddedCount) || rawAddedCount < 1) {
      triggerHaptic("error");
      setStockError("Stock amount must be at least 1.");
      return;
    }
    const exceedingProduct = selectedProducts.find((product) => {
      const piecesToAdd = computePiecesToAddForProduct(product, rawAddedCount);
      return (Number(product.stock) || 0) + piecesToAdd > MAX_PRODUCT_STOCK;
    });
    if (exceedingProduct) {
      triggerHaptic("error");
      const current = Number(exceedingProduct.stock) || 0;
      const maxCanAdd = Math.max(0, MAX_PRODUCT_STOCK - current);
      setStockError(
        `Cannot exceed maximum stock of ${MAX_PRODUCT_STOCK.toLocaleString("en-IN")} pieces for "${exceedingProduct.name}" (current: ${current}, max you can add: ${maxCanAdd} pcs).`
      );
      return;
    }
    setStockError("");
    setIsSubmitting(true);
    triggerHaptic("medium");
    try {
      const addedAtMs = fromDateInputValue(addedDate) ?? Date.now();
      const expiresAtMs = useExpiry
        ? fromDateInputValue(expiryDate) ??
          computeDefaultExpiryAt(addedAtMs, DEFAULT_FROZEN_EXPIRY_DAYS)
        : undefined;

      for (const product of selectedProducts) {
        if (!product.id) continue;
        const currentStock = Number(product.stock) || 0;
        const piecesToAdd = computePiecesToAddForProduct(product, rawAddedCount);
        const newStock = Math.min(MAX_PRODUCT_STOCK, currentStock + piecesToAdd);
        const isFrozenProd =
          normalizeProductCategory(product.category, product.name) === "frozen";
        const shouldTrackBatch =
          isFrozenProd ||
          recordBatch ||
          Boolean(product.trackBatches) ||
          (Array.isArray(product.stockBatches) && product.stockBatches.length > 0);
        const prodExpiresAtMs =
          isFrozenProd || useExpiry
            ? expiresAtMs || computeDefaultExpiryAt(addedAtMs, DEFAULT_FROZEN_EXPIRY_DAYS)
            : undefined;

        const nextBatches = shouldTrackBatch
          ? addStockBatchToProduct(product, {
              qtyPieces: piecesToAdd,
              addedAt: addedAtMs,
              ...(prodExpiresAtMs !== undefined ? { expiresAt: prodExpiresAtMs } : {}),
            })
          : undefined;

        const updatePayload: Partial<Product> = {
          stock: newStock,
          ...(shouldTrackBatch
            ? { trackBatches: true, stockBatches: nextBatches }
            : {}),
        };

        updateProductOptimistic(product.id, updatePayload);
        updateProduct(product.id, updatePayload, currentStock).catch((err) =>
          console.error("Background stock update error:", err)
        );
        if (user) {
          const expNote =
            shouldTrackBatch && prodExpiresAtMs
              ? ` [Batch Exp ${formatBatchDateShort(prodExpiresAtMs)}]`
              : "";
          logActivity(
            "stock_modification",
            `Bulk added ${piecesToAdd} pcs to stock of "${product.name}" (New stock: ${newStock})${expNote}`,
            user.uid,
            user.displayName || "Admin",
            user.email || ""
          ).catch((err) => console.error(err));
        }
      }
      triggerHaptic("success");
      onClose();
    } catch (err: any) {
      console.error("Failed to add stock:", err);
      setStockError(err.message || "Failed to update stock. Please try again.");
      triggerHaptic("error");
      setIsSubmitting(false);
    }
  };

  const targetSheetHeight =
    pullState === "full"
      ? "92vh"
      : selectedProducts.length > 0
      ? "82vh"
      : "64vh";

  return (
    <motion.div
      initial={perfMode ? false : { opacity: 1 }}
      animate={{ opacity: 1 }}
      exit={
        perfMode
          ? undefined
          : {
              opacity: 1,
              transition: { duration: 0.21 },
            }
      }
      className="fixed inset-0 z-[70] flex items-end justify-center p-0"
    >
      <motion.div
        initial={perfMode ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={perfMode ? undefined : { opacity: 0 }}
        transition={perfMode ? { duration: 0 } : SHEET_BACKDROP_TRANSITION}
        onClick={onClose}
        className="absolute inset-0 bg-slate-950/45 dark:bg-slate-950/70 backdrop-blur-md transform-gpu"
      />
      <motion.div
        drag="y"
        dragControls={stockDragControls}
        dragListener={false}
        dragConstraints={{ top: 0, bottom: 0 }}
        dragElastic={{ top: 0.12, bottom: 0.45 }}
        onDragEnd={(e, info) => {
          const expandOffsetThreshold = 75;
          const closeOffsetThreshold = 85;
          const swipeVelocityThreshold = 380;

          if (pullState === "half") {
            if (
              info.offset.y < -expandOffsetThreshold ||
              (info.offset.y < -35 && info.velocity.y < -swipeVelocityThreshold)
            ) {
              setPullState("full");
              triggerHaptic("medium");
            } else if (
              info.offset.y > closeOffsetThreshold ||
              (info.offset.y > 40 && info.velocity.y > swipeVelocityThreshold)
            ) {
              triggerHaptic("light");
              onClose();
            }
          } else if (pullState === "full") {
            if (info.offset.y > 190 || (info.offset.y > 95 && info.velocity.y > 650)) {
              triggerHaptic("light");
              onClose();
            } else if (
              info.offset.y > expandOffsetThreshold ||
              (info.offset.y > 35 && info.velocity.y > swipeVelocityThreshold)
            ) {
              setPullState("half");
              triggerHaptic("medium");
            }
          }
        }}
        initial={perfMode ? false : { y: "100%", opacity: 0.6, height: targetSheetHeight }}
        animate={{
          y: 0,
          opacity: 1,
          height: targetSheetHeight,
        }}
        exit={
          perfMode
            ? undefined
            : {
                y: "104%",
                opacity: 0,
                transition: {
                  y: { duration: 0.2, ease: [0.32, 0, 0.67, 0] },
                  opacity: { duration: 0.16, ease: "easeIn" },
                },
              }
        }
        transition={
          perfMode
            ? { duration: 0 }
            : {
                y: { type: "spring", stiffness: 360, damping: 32, mass: 0.8 },
                height: { type: "spring", stiffness: 260, damping: 28, mass: 0.85 },
                opacity: { duration: 0.18, ease: "easeOut" },
              }
        }
        className="bg-[#fcf8ff] dark:bg-[#161923] w-full max-w-lg p-5 pb-6 sm:pb-6 relative z-10 flex flex-col rounded-t-[2.5rem] rounded-b-none border-b-0 max-h-[92dvh] overflow-visible shadow-2xl border border-slate-200/80 dark:border-white/[0.08] transform-gpu will-change-[transform,height]"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-[calc(100%-2px)] inset-x-[-1px] h-[100dvh] bg-[#fcf8ff] dark:bg-[#161923] border-x border-slate-200/80 dark:border-white/[0.08]"
        />
        {/* Dedicated top drag handle & header zone — only dragging here moves/expands the sheet */}
        <motion.div
          initial={perfMode ? false : { opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={
            perfMode
              ? { duration: 0 }
              : { type: "spring", stiffness: 420, damping: 30, mass: 0.7 }
          }
          onPointerDown={(e) => stockDragControls.start(e)}
          className="pt-1.5 pb-1.5 -mt-1 cursor-row-resize touch-none select-none shrink-0"
        >
          <div className="w-12 h-1.5 bg-slate-200 dark:bg-slate-700 rounded-full mx-auto mb-3 shrink-0 transition-transform" />

          <div className="flex justify-between items-center mb-3 shrink-0">
            <div>
              <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100">
                Add Stock to Existing
              </h2>
              <p className="text-[10px] text-slate-400 dark:text-slate-500 font-bold uppercase tracking-wider mt-0.5">
                Select and enter restock quantities
              </p>
            </div>
            <div
              onPointerDown={(e) => e.stopPropagation()}
              className="flex gap-1.5 shrink-0"
            >
              <motion.button
                type="button"
                whileHover={{ scale: 1.06 }}
                whileTap={{ scale: 0.9 }}
                transition={{ type: "spring", stiffness: 430, damping: 24 }}
                onClick={() => {
                  triggerHaptic("medium");
                  setPullState(pullState === "full" ? "half" : "full");
                }}
                className="p-2.5 bg-slate-100/60 hover:bg-slate-200/80 dark:bg-slate-800/60 dark:hover:bg-slate-750 rounded-2xl text-indigo-600 dark:text-indigo-400 transition-colors cursor-pointer transform-gpu"
                title={pullState === "full" ? "Minimize View" : "Maximize View"}
              >
                <AnimatePresence mode="wait" initial={false}>
                  {pullState === "full" ? (
                    <motion.span
                      key="minimize-icon"
                      initial={{ scale: 0.65, opacity: 0, rotate: -45 }}
                      animate={{ scale: 1, opacity: 1, rotate: 0 }}
                      exit={{ scale: 0.65, opacity: 0, rotate: 45 }}
                      transition={{ duration: 0.18, ease: "easeOut" }}
                      className="flex items-center justify-center"
                    >
                      <Minimize2 size={16} />
                    </motion.span>
                  ) : (
                    <motion.span
                      key="maximize-icon"
                      initial={{ scale: 0.65, opacity: 0, rotate: 45 }}
                      animate={{ scale: 1, opacity: 1, rotate: 0 }}
                      exit={{ scale: 0.65, opacity: 0, rotate: -45 }}
                      transition={{ duration: 0.18, ease: "easeOut" }}
                      className="flex items-center justify-center"
                    >
                      <Maximize2 size={16} />
                    </motion.span>
                  )}
                </AnimatePresence>
              </motion.button>
              <motion.button
                type="button"
                whileHover={{ scale: 1.06, rotate: 90 }}
                whileTap={{ scale: 0.9 }}
                transition={{ type: "spring", stiffness: 430, damping: 24 }}
                onClick={onClose}
                className="p-2.5 bg-slate-100/60 hover:bg-slate-200/80 dark:bg-slate-800/60 dark:hover:bg-slate-750 rounded-2xl text-slate-500 dark:text-slate-400 transition-colors cursor-pointer transform-gpu"
              >
                <X size={16} />
              </motion.button>
            </div>
          </div>
        </motion.div>

        <AnimatePresence initial={false}>
          {stockError && (
            <motion.div
              key="stock-error-banner"
              initial={{ opacity: 0, y: -8, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -6, scale: 0.97 }}
              transition={{ type: "spring", stiffness: 420, damping: 28 }}
              className="p-3 mb-3 bg-red-50 dark:bg-red-500/10 border border-red-200 dark:border-red-900/30 text-red-600 dark:text-red-400 rounded-xl text-xs font-semibold flex items-center justify-between shrink-0"
            >
              <span className="flex items-center gap-2">
                <AlertTriangle size={14} className="shrink-0" />
                {stockError}
              </span>
              <button onClick={() => setStockError("")} className="text-red-500 hover:text-red-700">
                <X size={14} />
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {products.length === 0 ? (
          <div className="flex flex-col items-center justify-center p-8 text-center bg-slate-50 dark:bg-slate-800/50 rounded-3xl mt-4">
            <Package
              size={48}
              className="text-slate-400 dark:text-slate-500 mb-4"
            />
            <h3 className="text-lg font-bold text-slate-800 dark:text-slate-100 mb-2">
              No Products Found
            </h3>
            <p className="text-sm font-medium text-slate-500 dark:text-slate-400 max-w-[200px] mb-6">
              You need to create a product first before you can add stock to it.
            </p>
            <motion.button
              whileHover={{ scale: 1.02 }}
              whileTap={{ scale: 0.96 }}
              onClick={onClose}
              className="bg-indigo-600 hover:bg-indigo-700 text-white font-bold tracking-wide rounded-xl py-3 px-6 shadow-lg shadow-indigo-600/30 transition-colors text-sm cursor-pointer"
            >
              Close & Add Product
            </motion.button>
          </div>
        ) : (
          <form
            onSubmit={handleSubmit}
            className="space-y-3 flex flex-col flex-1 min-h-0"
          >
            <div className="flex flex-col flex-1 min-h-0">
              <motion.div
                initial={perfMode ? false : { opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={
                  perfMode
                    ? { duration: 0 }
                    : { type: "spring", stiffness: 420, damping: 30, mass: 0.7, delay: 0.04 }
                }
                className="flex items-center gap-2 mb-3 shrink-0"
              >
                <label className="text-xs font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider">
                  Select Product
                </label>
                <div className="flex-1 relative">
                  <input
                    type="text"
                    placeholder="Search products..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800/80 rounded-xl px-3 py-2 text-sm outline-none placeholder-slate-400 dark:placeholder-slate-500 text-slate-800 dark:text-slate-100 font-medium transition-all focus:border-indigo-500"
                  />
                </div>
              </motion.div>

              <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain custom-scrollbar">
                <motion.div
                  layout={!perfMode}
                  transition={
                    perfMode
                      ? { duration: 0 }
                      : { type: "spring", stiffness: 280, damping: 28, mass: 0.82 }
                  }
                  className={`grid gap-3 p-1 pb-4 auto-rows-max ${
                    pullState === "full"
                      ? "grid-cols-2 sm:grid-cols-3 md:grid-cols-4"
                      : "grid-cols-2"
                  }`}
                >
                  {filteredProducts.length === 0 && (
                    <p className="text-sm text-slate-400 col-span-full text-center py-8">
                      No products match your search.
                    </p>
                  )}
                  {filteredProducts.map((p, idx) => {
                    const isSelected = selectedProducts.some(
                      (sp) => sp.id === p.id
                    );
                    const pImgUrl = getImageUrl(p.image);
                    return (
                      <motion.div
                        key={p.id || `p_${idx}`}
                        layout={!perfMode}
                        initial={perfMode ? false : { opacity: 0, y: 12, scale: 0.95 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        whileHover={{ y: -1.5, scale: 1.01 }}
                        whileTap={{ scale: 0.97 }}
                        transition={
                          perfMode
                            ? { duration: 0 }
                            : {
                                layout: {
                                  type: "spring",
                                  stiffness: 280,
                                  damping: 28,
                                  mass: 0.82,
                                },
                                type: "spring",
                                stiffness: 420,
                                damping: 28,
                                mass: 0.7,
                                delay: Math.min(0.06 + idx * 0.03, 0.22),
                                scale: { type: "spring", stiffness: 450, damping: 25 },
                              }
                        }
                        onClick={() => {
                          if (isSelected) {
                            setSelectedProducts(
                              selectedProducts.filter((sp) => sp.id !== p.id)
                            );
                          } else {
                            setSelectedProducts([...selectedProducts, p]);
                          }
                          triggerHaptic("light");
                        }}
                        className={`p-3 rounded-[1.25rem] cursor-pointer border-2 transition-colors duration-150 flex flex-col justify-between h-fit min-h-fit relative transform-gpu overflow-hidden ${
                          isSelected
                            ? "border-indigo-500 bg-indigo-50/80 dark:bg-indigo-950/50 shadow-[0_4px_20px_rgba(99,102,241,0.14)]"
                            : "border-slate-200/80 dark:border-white/[0.08] hover:border-indigo-500/40 bg-white dark:bg-[#1b1f2b] shadow-[0_1px_3px_rgba(15,23,42,0.04)] dark:shadow-none"
                        }`}
                      >
                        <AnimatePresence initial={false}>
                          {pullState === "full" && (
                            <motion.div
                              key="expanded-product-thumb"
                              initial={
                                perfMode
                                  ? false
                                  : { height: 0, opacity: 0, scale: 0.92, marginBottom: 0 }
                              }
                              animate={{
                                height: "auto",
                                opacity: 1,
                                scale: 1,
                                marginBottom: 10,
                              }}
                              exit={
                                perfMode
                                  ? undefined
                                  : { height: 0, opacity: 0, scale: 0.92, marginBottom: 0 }
                              }
                              transition={
                                perfMode
                                  ? { duration: 0 }
                                  : {
                                      height: {
                                        type: "spring",
                                        stiffness: 270,
                                        damping: 28,
                                        mass: 0.82,
                                      },
                                      opacity: { duration: 0.22, ease: "easeOut" },
                                      scale: {
                                        type: "spring",
                                        stiffness: 290,
                                        damping: 26,
                                      },
                                      marginBottom: { duration: 0.22, ease: "easeOut" },
                                    }
                              }
                              className="w-full overflow-hidden rounded-xl shrink-0"
                            >
                              <div className="w-full aspect-square rounded-xl overflow-hidden bg-slate-100 dark:bg-slate-950 flex items-center justify-center relative">
                                {pImgUrl ? (
                                  <img
                                    src={pImgUrl}
                                    alt={p.name}
                                    loading="eager"
                                    decoding="async"
                                    draggable={false}
                                    referrerPolicy="no-referrer"
                                    className="w-full h-full object-cover pointer-events-none"
                                  />
                                ) : (
                                  <ProductImagePlaceholder
                                    name={p.name}
                                    category={normalizeProductCategory(p.category, p.name)}
                                    size={64}
                                    className="w-full h-full"
                                    rounded="rounded-xl"
                                    showBorder={false}
                                    showShadow={false}
                                    isHome={true}
                                    monogramSize="bottom-0 right-2 text-[92px] sm:text-[108px] font-black"
                                  />
                                )}
                                <div className="absolute inset-0 bg-gradient-to-t from-black/15 via-transparent to-transparent pointer-events-none" />
                              </div>
                            </motion.div>
                          )}
                        </AnimatePresence>
                        <motion.div layout={!perfMode} className="min-w-0 w-full shrink-0">
                          <p className="font-bold text-sm text-slate-800 dark:text-slate-200 truncate leading-snug">
                            {p.name}
                          </p>
                          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 leading-snug truncate">
                            Stock: {p.stock} pcs
                          </p>
                        </motion.div>
                      </motion.div>
                    );
                  })}
                </motion.div>
              </div>
            </div>

            <AnimatePresence initial={false}>
              {selectedProducts.length > 0 && (
                <motion.div
                  key="selected-restock-footer"
                  initial={{ opacity: 0, y: 16, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 12, scale: 0.98 }}
                  transition={{
                    type: "spring",
                    stiffness: 410,
                    damping: 30,
                    mass: 0.72,
                  }}
                  className="space-y-3 pt-2 shrink-0"
                >
                  <div className="max-h-[38vh] overflow-y-auto overscroll-contain custom-scrollbar space-y-2.5 pr-0.5">
                    <div className="bg-slate-50/80 dark:bg-slate-900/50 p-3.5 rounded-2xl border border-slate-200/70 dark:border-slate-800/70">
                      <div className="flex justify-between items-center gap-2 mb-2 flex-wrap">
                        <label className="text-xs font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider">
                          Add {inputUnit === "packet" && hasPacketSelection ? "Packets" : "Quantity"} ({selectedProducts.length} selected)
                        </label>
                        {hasPacketSelection && (
                          <div className="inline-flex rounded-xl p-0.5 bg-white dark:bg-slate-950 border border-slate-200/80 dark:border-slate-700">
                            {(["piece", "packet"] as const).map((u) => (
                              <button
                                key={u}
                                type="button"
                                onClick={() => {
                                  triggerHaptic("selection");
                                  setInputUnit(u);
                                }}
                                className={`px-2 py-0.5 rounded-lg text-[10px] font-bold transition-colors cursor-pointer ${
                                  inputUnit === u
                                    ? "bg-indigo-600 text-white"
                                    : "text-slate-500 dark:text-slate-400"
                                }`}
                              >
                                {u === "packet" ? "Packets (10 pcs)" : "Pieces"}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                      <input
                        type="number"
                        min="1"
                        max={MAX_PRODUCT_STOCK}
                        required
                        value={amount}
                        onChange={(e) => {
                          const raw = e.target.value;
                          if (raw === "") {
                            setAmount("");
                            return;
                          }
                          const num = parseInt(raw, 10);
                          if (!isNaN(num) && num > MAX_PRODUCT_STOCK) {
                            triggerHaptic("warning");
                            setAmount(String(MAX_PRODUCT_STOCK));
                            setStockError(`Maximum stock per product is ${MAX_PRODUCT_STOCK.toLocaleString("en-IN")} units.`);
                          } else {
                            setAmount(raw);
                          }
                        }}
                        className="glass-input w-full font-mono text-xl py-2 px-3.5 rounded-xl border border-slate-200 dark:border-slate-800 focus:border-indigo-500"
                        placeholder="e.g. 10"
                      />
                    </div>
                  </div>
                  <motion.button
                    type="submit"
                    disabled={isSubmitting}
                    whileHover={isSubmitting ? undefined : { scale: 1.01, y: -1 }}
                    whileTap={isSubmitting ? undefined : { scale: 0.975 }}
                    className="w-full py-3.5 rounded-2xl font-black text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors shadow-lg shadow-indigo-600/30 flex items-center justify-center gap-2 cursor-pointer transform-gpu"
                  >
                    {isSubmitting ? (
                      <span className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                    ) : (
                      "Confirm Restock"
                    )}
                  </motion.button>
                </motion.div>
              )}
            </AnimatePresence>
          </form>
        )}
      </motion.div>
    </motion.div>
  );
}
