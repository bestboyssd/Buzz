import React, { useState, useRef } from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence } from "motion/react";
import {
  Package,
  Plus,
  Search,
  Trash2,
  Edit2,
  AlertTriangle,
  Layers,
  Sparkles,
  X,
} from "lucide-react";
import {
  formatPrice,
  useOptimizedTransition,
  useHardwareAcceleration,
  isPerformanceModeEnabled,
} from "../lib/utils";
import {
  addProduct,
  updateProduct,
  deleteProduct,
  Product,
  logActivity,
} from "../lib/firestoreHooks";
import { collection, doc } from "firebase/firestore";
import { db } from "../lib/firebase";
import {
  useGlobalProducts,
  getDeletedProductIds,
  getDeletedProductNames,
} from "../lib/ProductsContext";
import { useAuth } from "../lib/AuthContext";
import { triggerHaptic } from "../lib/haptics";
import { base64ToBytes, getImageUrl } from "../lib/imageUtils";
import { ProfileMenu } from "../components/ProfileMenu";
import { ProductImagePlaceholder } from "../components/ProductImagePlaceholder";
import { BatchDetailsSheet } from "../components/BatchDetailsSheet";
import { AddProductModal } from "../components/products/AddProductModal";
import { AddStockModal } from "../components/products/AddStockModal";
import {
  SHEET_BACKDROP_TRANSITION,
  SHEET_VARIANTS,
  SHEET_ITEM_VARIANTS,
} from "../components/products/productSheetAnimations";
import { normalizeProductCategory } from "../lib/gemini/edgeConfig";
import {
  getExpiryStatus,
  isFrozenCategory,
  normalizeStockBatches,
} from "../lib/batchUtils";

export function Products() {
  const { user, isRealAdmin } = useAuth();
  const [isAdding, setIsAdding] = useState(false);
  const [showAddOptions, setShowAddOptions] = useState(false);
  const [isAddingStock, setIsAddingStock] = useState(false);
  const [addStockInitialProductId, setAddStockInitialProductId] = useState<string | null>(null);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [viewingBatchesProduct, setViewingBatchesProduct] = useState<Product | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [stockFilter, setStockFilter] = useState<"all" | "low" | "out">("all");
  const [optionsShake, setOptionsShake] = useState(false);
  const [perfMode, setPerfMode] = useState(() => isPerformanceModeEnabled());
  const segDragRef = useRef<{ startX: number; dragged: boolean }>({ startX: 0, dragged: false });

  React.useEffect(() => {
    const syncPerf = () => setPerfMode(isPerformanceModeEnabled());
    window.addEventListener("performanceModeChanged", syncPerf);
    return () => window.removeEventListener("performanceModeChanged", syncPerf);
  }, []);

  // Close active modal on Escape key or Android hardware back button
  React.useEffect(() => {
    const anyModalOpen =
      Boolean(confirmDeleteId) ||
      isAdding ||
      Boolean(editingProduct) ||
      Boolean(viewingBatchesProduct) ||
      isAddingStock ||
      showAddOptions;

    if (!anyModalOpen) return;

    const closeTopModal = () => {
      if (confirmDeleteId) {
        setConfirmDeleteId(null);
      } else if (viewingBatchesProduct) {
        setViewingBatchesProduct(null);
      } else if (isAdding) {
        setIsAdding(false);
      } else if (editingProduct) {
        setEditingProduct(null);
      } else if (isAddingStock) {
        setIsAddingStock(false);
        setAddStockInitialProductId(null);
      } else if (showAddOptions) {
        setShowAddOptions(false);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        closeTopModal();
      }
    };

    const handleAndroidBack = (e: Event) => {
      e.preventDefault();
      closeTopModal();
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("androidBackPress", handleAndroidBack);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("androidBackPress", handleAndroidBack);
    };
  }, [confirmDeleteId, isAdding, editingProduct, viewingBatchesProduct, isAddingStock, showAddOptions]);

  const {
    products,
    allProducts,
    loading,
    removeProductOptimistic,
    updateProductOptimistic,
  } = useGlobalProducts(search);

  const catalogStats = React.useMemo(() => {
    const source = Array.isArray(allProducts) ? allProducts : products;
    let low = 0;
    let out = 0;
    source.forEach((p) => {
      const s = Number(p.stock) || 0;
      const isFrozen =
        normalizeProductCategory(p.category, p.name) === "frozen";
      if (s <= 0) out += 1;
      else if (s <= (isFrozen ? 50 : 5)) low += 1;
    });
    return {
      total: source.length,
      low,
      out,
    };
  }, [allProducts, products]);

  // Auto-heal any product that was created with an invalid category like "General"
  const healedProductIdsRef = React.useRef<Set<string>>(new Set());
  React.useEffect(() => {
    const deletedIds = getDeletedProductIds();
    const deletedNames = getDeletedProductNames();
    products.forEach((p) => {
      if (
        !p.id ||
        healedProductIdsRef.current.has(p.id) ||
        deletedIds.has(String(p.id)) ||
        deletedNames.has(String(p.name || "").toLowerCase().trim())
      ) {
        return;
      }
      const rawCat = String(p.category || "").toLowerCase().trim();
      const needsCatHeal =
        rawCat !== "fresh" && rawCat !== "frozen" && rawCat !== "cold drinks";
      const rawBatches = Array.isArray(p.stockBatches) ? p.stockBatches : [];
      const hasLegacyBatchArtifact = rawBatches.some(
        (b: any) =>
          b &&
          ((b.id === "batch_1796382454804_72jii" && Number(b.initialQty) === 164 && Number(b.remainingQty) <= 160) ||
            b.id === "batch_1796400092845_pw2d0" ||
            b.id === "batch_1796400121197_gpnrp")
      );
      if (needsCatHeal || hasLegacyBatchArtifact) {
        healedProductIdsRef.current.add(p.id);
        const healedCat = normalizeProductCategory(p.category, p.name);
        const healedBatches = hasLegacyBatchArtifact
          ? normalizeStockBatches(rawBatches, Number(p.stock) || 0)
          : undefined;
        const healPayload: Partial<Product> = {
          ...(needsCatHeal ? { category: healedCat } : {}),
          ...(healedBatches ? { stockBatches: healedBatches, trackBatches: true } : {}),
        };
        updateProductOptimistic(p.id, healPayload);
        updateProduct(p.id, healPayload, Number(p.stock) || 0).catch(() => {});
      }
    });
  }, [products, updateProductOptimistic]);

  const filteredProducts = React.useMemo(() => {
    if (stockFilter === "all") return products;
    return products.filter((p) => {
      const s = Number(p.stock) || 0;
      if (stockFilter === "out") return s <= 0;
      if (stockFilter === "low") {
        const isFrozen =
          normalizeProductCategory(p.category, p.name) === "frozen";
        return s > 0 && s <= (isFrozen ? 50 : 5);
      }
      return true;
    });
  }, [products, stockFilter]);

  const handleDeleteClick = (id?: string) => {
    if (!id || !isRealAdmin) return;
    triggerHaptic("medium");
    setConfirmDeleteId(id);
  };

  const confirmDelete = async () => {
    if (!confirmDeleteId || !isRealAdmin) {
      setConfirmDeleteId(null);
      return;
    }
    const sourceList = Array.isArray(allProducts) ? allProducts : products;
    const targetProduct = sourceList.find((p) => p.id === confirmDeleteId);
    const targetName = targetProduct ? targetProduct.name : "";
    const delId = confirmDeleteId;
    setConfirmDeleteId(null);
    try {
      removeProductOptimistic(delId, targetName || undefined);
      await deleteProduct(delId, targetName || undefined);
      if (user) {
        logActivity(
          "stock_modification",
          `Product deleted: "${targetName || "Unknown Product"}"`,
          user.uid,
          user.displayName || "Admin",
          user.email || ""
        ).catch((err) => console.error(err));
      }
      triggerHaptic("success");
    } catch (err: any) {
      console.error("Failed to delete product:", err);
      triggerHaptic("error");
    }
  };

  const pageTransition = useOptimizedTransition({
    duration: 0.22,
    ease: [0.22, 1, 0.36, 1],
  });
  const gpuClass = useHardwareAcceleration();

  return (
    <motion.div
      initial={perfMode ? false : { opacity: 0, y: 8, scale: 0.992 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={
        perfMode
          ? undefined
          : {
              opacity: 0,
              y: -4,
              scale: 0.992,
              transition: { duration: 0.11, ease: [0.32, 0, 0.67, 0] },
            }
      }
      transition={pageTransition}
      className={`min-h-full flex flex-col pb-2 px-4 pt-10 w-full max-w-lg md:max-w-2xl mx-auto [overflow-anchor:none] ${gpuClass}`}
    >
      <motion.header
        initial={perfMode ? false : { opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={
          perfMode
            ? { duration: 0 }
            : { type: "spring", stiffness: 420, damping: 30, mass: 0.7 }
        }
        className="flex items-center justify-between mb-5 pl-1 shrink-0"
      >
        <div>
          <h1 className="text-3xl font-extrabold tracking-tight text-slate-900 dark:text-slate-100">
            Inventory <span className="text-indigo-600 dark:text-indigo-400">Stock</span>
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 font-medium mt-1 flex items-center gap-1.5 flex-wrap">
            <span className="font-mono tabular-nums font-semibold text-slate-600 dark:text-slate-300">
              {catalogStats.total}
            </span>{" "}
            in catalog
            <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
              ·
            </span>
            <span
              className={
                catalogStats.low > 0
                  ? "text-amber-600 dark:text-amber-400 font-semibold"
                  : ""
              }
            >
              <span className="font-mono tabular-nums font-bold">{catalogStats.low}</span> low
            </span>
            <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
              ·
            </span>
            <span
              className={
                catalogStats.out > 0
                  ? "text-red-600 dark:text-red-400 font-semibold"
                  : ""
              }
            >
              <span className="font-mono tabular-nums font-bold">{catalogStats.out}</span> out of stock
            </span>
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <motion.button
            type="button"
            aria-label="Add product or stock"
            whileHover={perfMode ? undefined : { scale: 1.06 }}
            whileTap={perfMode ? undefined : { scale: 0.9 }}
            transition={{ type: "spring", stiffness: 450, damping: 24 }}
            onClick={() => {
              triggerHaptic("heavy");
              setShowAddOptions(true);
            }}
            className="bg-indigo-600 hover:bg-indigo-700 text-white rounded-full shadow-md shadow-indigo-600/25 w-10 h-10 flex items-center justify-center transition-colors duration-150 cursor-pointer transform-gpu"
          >
            <motion.span
              animate={{ rotate: showAddOptions ? 45 : 0 }}
              transition={{ type: "spring", stiffness: 420, damping: 24 }}
              className="flex items-center justify-center"
            >
              <Plus size={20} strokeWidth={2.5} />
            </motion.span>
          </motion.button>
          <ProfileMenu />
        </div>
      </motion.header>

      <motion.div
        initial={perfMode ? false : { opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={
          perfMode
            ? { duration: 0 }
            : { type: "spring", stiffness: 420, damping: 30, mass: 0.7, delay: 0.04 }
        }
        className="relative mb-4 shrink-0"
      >
        <input
          type="text"
          placeholder="Search products..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className={`glass-input w-full !pl-10 ${
            search ? "!pr-10" : "!pr-4"
          } text-xs sm:text-sm font-medium`}
        />
        <Search
          className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 z-10 pointer-events-none"
          size={16}
        />
        {search && (
          <button
            type="button"
            onClick={() => {
              triggerHaptic("soft");
              setSearch("");
            }}
            aria-label="Clear search"
            className="absolute right-2.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <X size={15} />
          </button>
        )}
      </motion.div>

      {/* Material 3 Segmented Stock Health Filter Tabs — Pure GPU Compositor translate3d */}
      <motion.div
        initial={perfMode ? false : { opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={
          perfMode
            ? { duration: 0 }
            : { type: "spring", stiffness: 420, damping: 30, mass: 0.7, delay: 0.08 }
        }
        onPointerDown={(e) => {
          segDragRef.current = { startX: e.clientX, dragged: false };
        }}
        onTouchStart={(e) => {
          const touch = e.touches[0];
          if (!touch) return;
          segDragRef.current = { startX: touch.clientX, dragged: false };
        }}
        onTouchMove={(e) => {
          const touch = e.touches[0];
          if (!touch) return;
          if (Math.abs(touch.clientX - segDragRef.current.startX) <= 6) return;
          segDragRef.current.dragged = true;
          const rect = e.currentTarget.getBoundingClientRect();
          const innerWidth = Math.max(1, rect.width - 8);
          const tabs = ["all", "low", "out"] as const;
          const relX = Math.max(0, Math.min(innerWidth - 1, touch.clientX - (rect.left + 4)));
          const idx = Math.min(tabs.length - 1, Math.max(0, Math.floor((relX / innerWidth) * tabs.length)));
          const next = tabs[idx];
          if (next && next !== stockFilter) {
            triggerHaptic("selection");
            setStockFilter(next);
          }
        }}
        onPointerMove={(e) => {
          if (e.buttons !== 1) return;
          if (Math.abs(e.clientX - segDragRef.current.startX) <= 6) return;
          segDragRef.current.dragged = true;
          const rect = e.currentTarget.getBoundingClientRect();
          const innerWidth = Math.max(1, rect.width - 8);
          const tabs = ["all", "low", "out"] as const;
          const relX = Math.max(0, Math.min(innerWidth - 1, e.clientX - (rect.left + 4)));
          const idx = Math.min(tabs.length - 1, Math.max(0, Math.floor((relX / innerWidth) * tabs.length)));
          const next = tabs[idx];
          if (next && next !== stockFilter) {
            triggerHaptic("selection");
            setStockFilter(next);
          }
        }}
        className="relative grid grid-cols-3 p-1 mb-5 bg-[#ece6f0] dark:bg-[#161922] border border-slate-200/80 dark:border-white/[0.07] rounded-full select-none touch-pan-y shrink-0 isolate"
      >
        <div
          aria-hidden="true"
          style={{
            width: "calc((100% - 8px) / 3)",
            transform: `translate3d(${
              stockFilter === "all" ? 0 : stockFilter === "low" ? 100 : 200
            }%, 0, 0)`,
            transition: "transform 260ms cubic-bezier(0.22, 1, 0.36, 1)",
          }}
          className="absolute top-1 bottom-1 left-1 bg-[#e0e7ff] dark:bg-indigo-500/25 border border-indigo-200/70 dark:border-indigo-400/30 rounded-full shadow-2xs dark:shadow-none pointer-events-none transform-gpu will-change-transform"
        />
        {(
          [
            { id: "all", label: "All Items" },
            { id: "low", label: "Low Stock" },
            { id: "out", label: "Out of Stock" },
          ] as const
        ).map((tab) => {
          const active = stockFilter === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                if (segDragRef.current.dragged) {
                  segDragRef.current.dragged = false;
                  return;
                }
                if (stockFilter === tab.id) return;
                triggerHaptic("selection");
                setStockFilter(tab.id);
              }}
              className={`relative z-10 min-w-0 min-h-[36px] px-2 sm:px-3 py-1.5 rounded-full text-xs font-bold outline-none transition-colors duration-150 flex items-center justify-center whitespace-nowrap cursor-pointer ${
                active
                  ? "text-indigo-950 dark:text-indigo-100"
                  : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
              }`}
            >
              <span className="relative z-10 truncate">{tab.label}</span>
            </button>
          );
        })}
      </motion.div>

      {/* Stable height & scroll-anchor-isolated inventory list container */}
      <div className="flex-1 flex flex-col min-h-[320px] [overflow-anchor:none]">
        {loading ? null : filteredProducts.length === 0 ? (
          <motion.div
            key="stock-empty-state"
            initial={perfMode ? false : { opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={
              perfMode
                ? { duration: 0 }
                : { type: "spring", stiffness: 420, damping: 32, mass: 0.65 }
            }
            className="bg-white dark:bg-[#1b1f2b] border border-slate-200/75 dark:border-white/[0.07] rounded-[28px] text-center py-14 px-6 text-slate-500 flex-1 flex flex-col items-center justify-center gap-2 shadow-[0_1px_3px_rgba(15,23,42,0.04)] dark:shadow-none transform-gpu"
          >
            <Package
              size={44}
              className="text-slate-300 dark:text-slate-600 mb-1"
            />
            <p className="font-bold text-slate-800 dark:text-slate-200 text-base">
              {stockFilter === "low"
                ? "No low stock products"
                : stockFilter === "out"
                ? "No out-of-stock products"
                : "No matching products"}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-xs">
              {stockFilter === "low"
                ? "All stocked items currently have more than 5 units available."
                : stockFilter === "out"
                ? "Every product in your catalog currently has stock available."
                : search
                ? "No products match your search query."
                : "Tap the + button above to add your first product."}
            </p>
            {(stockFilter !== "all" || search) && (
              <button
                type="button"
                onClick={() => {
                  triggerHaptic("light");
                  setStockFilter("all");
                  setSearch("");
                }}
                className="mt-2 px-4 py-2 rounded-full bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 text-xs font-bold hover:bg-indigo-100 dark:hover:bg-indigo-500/25 transition-colors cursor-pointer"
              >
                Show All Items
              </button>
            )}
          </motion.div>
        ) : (
          <div
            key="stock-list-state"
            className="space-y-3 [overflow-anchor:none]"
          >
            {filteredProducts.map((product, idx) => {
              const pStock = Number(product.stock) || 0;
              const isFrozenItem =
                normalizeProductCategory(product.category, product.name) === "frozen";
              const isLowStock = pStock > 0 && pStock <= (isFrozenItem ? 50 : 5);
              const isOutOfStock = pStock === 0;

              return (
                <motion.div
                  key={product.id ? `prod_${product.id}` : `prod_idx_${idx}`}
                  layout={perfMode ? false : "position"}
                  initial={perfMode ? false : { opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  whileHover={perfMode ? undefined : { y: -1.5, scale: 1.006 }}
                  whileTap={perfMode ? undefined : { scale: 0.985 }}
                  transition={
                    perfMode
                      ? { duration: 0 }
                      : {
                          layout: { type: "spring", stiffness: 420, damping: 34, mass: 0.65 },
                          type: "spring",
                          stiffness: 460,
                          damping: 32,
                          mass: 0.62,
                          delay: Math.min(idx * 0.016, 0.1),
                        }
                  }
                  className={`bg-white dark:bg-[#1b1f2b] hover:bg-[#f8f5fc] dark:hover:bg-[#222736] active:bg-[#f0ebf8] dark:active:!bg-[#262b3c] transition-[background-color,border-color,box-shadow] duration-150 border rounded-[28px] shadow-[0_1px_3px_rgba(15,23,42,0.04)] dark:shadow-none p-3.5 sm:p-4 min-h-[118px] sm:min-h-[124px] flex items-center gap-3.5 overflow-hidden relative group text-slate-800 transform-gpu ${
                    isOutOfStock
                      ? "border-red-500/40 dark:border-red-500/35"
                      : isLowStock
                      ? "border-amber-500/40 dark:border-amber-500/35"
                      : "border-slate-200/75 dark:border-white/[0.07]"
                  }`}
                >
                  <div className="w-18 h-18 sm:w-20 sm:h-20 shrink-0 rounded-2xl overflow-hidden bg-slate-100 dark:bg-slate-800 border border-slate-200/60 dark:border-slate-700/60">
                    {(() => {
                      const imgUrl = getImageUrl(product.image);
                      return imgUrl ? (
                        <img
                          src={imgUrl}
                          alt={product.name}
                          loading="eager"
                          decoding="async"
                          draggable={false}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                        />
                      ) : (
                        <ProductImagePlaceholder
                          name={product.name}
                          category={product.category}
                          rounded="rounded-2xl"
                          size={26}
                          className="w-full h-full transition-transform duration-300 group-hover:scale-105"
                          showBorder={false}
                          showShadow={false}
                          monogramSize="bottom-0 right-1 text-[38px] font-black"
                        />
                      );
                    })()}
                  </div>

                  {(() => {
                    const normalizedBatches =
                      product.trackBatches ||
                      (Array.isArray(product.stockBatches) && product.stockBatches.length > 0)
                        ? normalizeStockBatches(product.stockBatches, pStock)
                        : [];
                    const activeLots = normalizedBatches.filter((b) => (b.remainingQty ?? 0) > 0);
                    const nextLot = activeLots[0];
                    const nextExpiry = nextLot?.expiresAt ? getExpiryStatus(nextLot.expiresAt) : null;
                    const showBatchButton =
                      isFrozenItem ||
                      activeLots.length > 0 ||
                      normalizedBatches.length > 0 ||
                      Boolean(product.trackBatches);

                    return (
                      <div className="flex-1 min-w-0 flex flex-col justify-between gap-2">
                        <div className="flex items-start justify-between gap-2.5">
                          <div className="flex-1 min-w-0 flex flex-col gap-0.5">
                            <h3 className="font-bold text-base sm:text-lg text-slate-900 dark:text-slate-100 truncate leading-snug">
                              {product.name}
                            </h3>

                            <span
                              className={`text-xs font-mono tabular-nums font-bold leading-tight whitespace-nowrap truncate ${
                                isOutOfStock
                                  ? "text-red-600 dark:text-red-400"
                                  : isLowStock
                                  ? "text-amber-600 dark:text-amber-400"
                                  : "text-slate-500 dark:text-slate-400"
                              }`}
                            >
                              {isOutOfStock
                                ? "Out of stock"
                                : isLowStock
                                  ? `Low stock (${pStock})`
                                  : `${pStock} in stock`}
                            </span>

                            <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
                              <span className="text-xs font-medium text-slate-500 dark:text-slate-400 capitalize leading-tight">
                                {normalizeProductCategory(product.category, product.name)}
                              </span>
                            </div>
                          </div>

                          {/* Ergonomic 40x40px Action Buttons */}
                          <div className="flex items-center gap-2 shrink-0 pt-0.5">
                            <motion.button
                              type="button"
                              aria-label={`Edit ${product.name}`}
                              whileHover={{ scale: 1.06, y: -1 }}
                              whileTap={{ scale: 0.9 }}
                              transition={{ type: "spring", stiffness: 450, damping: 24 }}
                              onClick={() => {
                                triggerHaptic("selection");
                                setEditingProduct(product);
                              }}
                              className="w-10 h-10 flex items-center justify-center bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-indigo-500/20 dark:hover:text-indigo-300 border border-slate-200/80 dark:border-slate-700 rounded-xl transition-colors duration-150 cursor-pointer transform-gpu"
                            >
                              <Edit2 size={16} />
                            </motion.button>
                            <motion.button
                              type="button"
                              disabled={!isRealAdmin}
                              aria-label={`Delete ${product.name}`}
                              title={!isRealAdmin ? "Only Administrators can delete products" : `Delete ${product.name}`}
                              whileHover={isRealAdmin ? { scale: 1.06, y: -1 } : undefined}
                              whileTap={isRealAdmin ? { scale: 0.9 } : undefined}
                              transition={{ type: "spring", stiffness: 450, damping: 24 }}
                              onClick={() => handleDeleteClick(product.id)}
                              className="w-10 h-10 flex items-center justify-center bg-red-50/80 dark:bg-red-500/10 text-red-600 dark:text-red-400 hover:bg-red-100 dark:hover:bg-red-500/20 border border-red-200/80 dark:border-red-500/25 rounded-xl transition-colors duration-150 cursor-pointer transform-gpu disabled:opacity-35 disabled:pointer-events-none"
                            >
                              <Trash2 size={16} />
                            </motion.button>
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-200/60 dark:border-white/[0.06]">
                          <span className="font-extrabold text-indigo-600 dark:text-indigo-400 font-mono tabular-nums text-base sm:text-lg leading-none shrink-0">
                            ₹{formatPrice(product.price)}
                          </span>

                          {showBatchButton && (
                            <button
                              type="button"
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={(e) => {
                                e.stopPropagation();
                                triggerHaptic("light");
                                setViewingBatchesProduct(product);
                              }}
                              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold border transition-all cursor-pointer active:scale-95 min-w-0 max-w-full ${
                                activeLots.length === 0 && isFrozenItem
                                  ? "bg-cyan-500/12 text-cyan-700 dark:text-cyan-300 border-cyan-500/30 hover:bg-cyan-500/20"
                                  : activeLots.length === 0
                                    ? "bg-slate-500/10 text-slate-600 dark:text-slate-300 border-slate-500/20"
                                    : nextExpiry?.hasExpiry && nextExpiry.tone === "red"
                                      ? "bg-rose-500/12 text-rose-600 dark:text-rose-300 border-rose-500/30"
                                      : isFrozenItem
                                        ? "bg-cyan-500/12 text-cyan-700 dark:text-cyan-300 border-cyan-500/30 hover:bg-cyan-500/20"
                                        : "bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border-indigo-500/25 hover:bg-indigo-500/20"
                              }`}
                            >
                              <Layers size={11} className="shrink-0" />
                              <span className="truncate whitespace-nowrap">
                                See batches
                              </span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })()}
                </motion.div>
              );
            })}
          </div>
        )}
      </div>

      {/* Delete Confirmation & Modals */}
      {createPortal(
        <>
          <AnimatePresence>
            {confirmDeleteId && (
              <div
                key="delete-modal"
                className="fixed inset-0 z-[100] flex items-center justify-center p-4"
              >
                <motion.div
                  initial={perfMode ? false : { opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={perfMode ? undefined : { opacity: 0 }}
                  transition={perfMode ? { duration: 0 } : SHEET_BACKDROP_TRANSITION}
                  onClick={() => setConfirmDeleteId(null)}
                  className="absolute inset-0 bg-slate-900/45 dark:bg-slate-950/70 backdrop-blur-md transform-gpu"
                />
                <motion.div
                  initial={perfMode ? false : { scale: 0.9, opacity: 0, y: 12, filter: "blur(6px)" }}
                  animate={{ scale: 1, opacity: 1, y: 0, filter: "blur(0px)" }}
                  exit={perfMode ? undefined : { scale: 0.93, opacity: 0, y: 8, filter: "blur(4px)" }}
                  transition={
                    perfMode
                      ? { duration: 0 }
                      : {
                          type: "spring",
                          stiffness: 420,
                          damping: 29,
                          mass: 0.75,
                        }
                  }
                  className="bg-white dark:bg-[#1b1f2b] w-full max-w-sm p-6 relative z-10 rounded-[2rem] text-center shadow-2xl border border-slate-200/80 dark:border-white/[0.08] transform-gpu will-change-transform"
                >
                  <motion.div
                    initial={perfMode ? false : { scale: 0.7, opacity: 0, rotate: -10 }}
                    animate={{ scale: 1, opacity: 1, rotate: 0 }}
                    transition={
                      perfMode
                        ? { duration: 0 }
                        : {
                            type: "spring",
                            stiffness: 440,
                            damping: 22,
                            delay: 0.04,
                          }
                    }
                    className="mx-auto w-16 h-16 bg-red-100 dark:bg-red-500/20 text-red-600 dark:text-red-400 rounded-full flex items-center justify-center mb-4"
                  >
                    <AlertTriangle size={32} />
                  </motion.div>
                  <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100 mb-2">
                    Delete Product
                  </h2>
                  <p className="text-slate-500 dark:text-slate-400 mb-6">
                    Are you sure you want to delete this product? This action
                    cannot be undone.
                  </p>
                  <div className="flex gap-3">
                    <motion.button
                      type="button"
                      whileHover={perfMode ? undefined : { scale: 1.02 }}
                      whileTap={perfMode ? undefined : { scale: 0.96 }}
                      onClick={() => setConfirmDeleteId(null)}
                      className="flex-1 py-3 rounded-xl font-bold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors duration-150 cursor-pointer"
                    >
                      Cancel
                    </motion.button>
                    <motion.button
                      type="button"
                      whileHover={perfMode ? undefined : { scale: 1.02 }}
                      whileTap={perfMode ? undefined : { scale: 0.96 }}
                      onClick={confirmDelete}
                      className="flex-1 py-3 rounded-xl font-bold text-white bg-red-600 hover:bg-red-700 transition-colors duration-150 shadow-lg shadow-red-600/30 cursor-pointer"
                    >
                      Delete
                    </motion.button>
                  </div>
                </motion.div>
              </div>
            )}
          </AnimatePresence>

          <AnimatePresence>
            {showAddOptions && (
              <div
                key="add-options-sheet"
                className="fixed inset-0 z-[100] flex items-end justify-center p-0"
              >
                <motion.div
                  initial={perfMode ? false : { opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={perfMode ? undefined : { opacity: 0 }}
                  transition={perfMode ? { duration: 0 } : SHEET_BACKDROP_TRANSITION}
                  onClick={() => setShowAddOptions(false)}
                  className="absolute inset-0 bg-slate-900/45 dark:bg-slate-950/70 backdrop-blur-md transform-gpu"
                />
                <motion.div
                  drag="y"
                  dragConstraints={{ top: 0, bottom: 0 }}
                  dragElastic={{ top: 0.08, bottom: 0.45 }}
                  onDrag={(e, info) => {
                    if (info.offset.y < -35 && !optionsShake) {
                      setOptionsShake(true);
                      triggerHaptic("medium");
                      setTimeout(() => setOptionsShake(false), 800);
                    }
                  }}
                  onDragEnd={(e, info) => {
                    if (info.offset.y > 80 || (info.offset.y > 40 && info.velocity.y > 380)) {
                      setShowAddOptions(false);
                    }
                  }}
                  variants={perfMode ? undefined : SHEET_VARIANTS}
                  initial={perfMode ? false : "hidden"}
                  animate={perfMode ? undefined : "visible"}
                  exit={perfMode ? undefined : "exit"}
                  className="bg-[#fcf8ff] dark:bg-[#161923] border border-slate-200/80 dark:border-white/[0.08] w-full max-w-lg p-6 pb-[calc(env(safe-area-inset-bottom)+2rem)] relative z-10 flex flex-col rounded-t-[2.5rem] rounded-b-none border-b-0 overflow-visible space-y-3 shadow-2xl transform-gpu will-change-transform"
                >
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute top-[calc(100%-2px)] inset-x-[-1px] h-[100dvh] bg-[#fcf8ff] dark:bg-[#161923] border-x border-slate-200/80 dark:border-white/[0.08]"
                  />
                  <motion.div
                    variants={perfMode ? undefined : SHEET_ITEM_VARIANTS}
                    className="flex flex-col items-center"
                  >
                    <motion.div
                      animate={
                        optionsShake
                          ? { x: [-6, 6, -6, 6, -3, 3, 0], y: [-2, 2, -2, 2, 0] }
                          : {}
                      }
                      transition={{ duration: 0.4 }}
                      className="w-12 h-1.5 bg-slate-200 dark:bg-slate-700 rounded-full mx-auto mb-4"
                    />
                    <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100 mb-3 text-center">
                      Update Inventory
                    </h2>
                  </motion.div>

                  <motion.button
                    type="button"
                    variants={perfMode ? undefined : SHEET_ITEM_VARIANTS}
                    whileHover={perfMode ? undefined : { scale: 1.012, y: -1 }}
                    whileTap={perfMode ? undefined : { scale: 0.975 }}
                    onClick={() => {
                      triggerHaptic("medium");
                      setShowAddOptions(false);
                      setIsAdding(true);
                    }}
                    className="w-full bg-indigo-600 hover:bg-indigo-700 text-white p-4 rounded-2xl font-bold flex items-center justify-center gap-3 shadow-lg shadow-indigo-600/20 transition-colors duration-150 cursor-pointer transform-gpu"
                  >
                    <Plus size={20} /> Create New Product
                  </motion.button>

                  <motion.button
                    type="button"
                    variants={perfMode ? undefined : SHEET_ITEM_VARIANTS}
                    whileHover={perfMode ? undefined : { scale: 1.012, y: -1 }}
                    whileTap={perfMode ? undefined : { scale: 0.975 }}
                    onClick={() => {
                      triggerHaptic("medium");
                      setShowAddOptions(false);
                      setIsAddingStock(true);
                    }}
                    className="w-full bg-white dark:bg-[#1b1f2b] hover:bg-[#f8f5fc] dark:hover:bg-[#222736] p-4 rounded-2xl font-bold flex items-center justify-center gap-3 text-slate-700 dark:text-slate-200 transition-colors duration-150 border border-slate-200/80 dark:border-white/[0.08] hover:border-indigo-500/30 cursor-pointer transform-gpu"
                  >
                    <Package size={20} /> Add Stock to Existing
                  </motion.button>
                </motion.div>
              </div>
            )}
          </AnimatePresence>

          <AnimatePresence>
            {isAdding && (
              <AddProductModal
                key="add-product-modal"
                onClose={() => setIsAdding(false)}
                products={Array.isArray(allProducts) ? allProducts : products}
              />
            )}
          </AnimatePresence>

          <AnimatePresence>
            {editingProduct && (
              <AddProductModal
                key={`edit-product-modal-${editingProduct.id || "item"}`}
                editingProduct={editingProduct}
                onClose={() => setEditingProduct(null)}
                products={Array.isArray(allProducts) ? allProducts : products}
              />
            )}
          </AnimatePresence>

          <AnimatePresence>
            {isAddingStock && (
              <AddStockModal
                key={`add-stock-modal-${addStockInitialProductId || "all"}`}
                onClose={() => {
                  setIsAddingStock(false);
                  setAddStockInitialProductId(null);
                }}
                products={Array.isArray(allProducts) ? allProducts : products}
                initialProductId={addStockInitialProductId}
              />
            )}
          </AnimatePresence>

          <BatchDetailsSheet
            isOpen={Boolean(viewingBatchesProduct)}
            onClose={() => setViewingBatchesProduct(null)}
            product={
              viewingBatchesProduct
                ? (Array.isArray(allProducts) ? allProducts : products).find(
                    (p) => p.id === viewingBatchesProduct.id
                  ) || viewingBatchesProduct
                : null
            }
            onAddBatch={(prod) => {
              setAddStockInitialProductId(prod.id || null);
              setIsAddingStock(true);
            }}
            onUpdateBatches={(prod, nextBatches, nextTrack = true) => {
              if (!prod.id) return;
              const isFrozenProd = isFrozenCategory(prod.category);
              const updatePayload: Partial<Product> = {
                trackBatches: isFrozenProd ? true : nextTrack,
                stockBatches: nextBatches,
              };
              updateProductOptimistic(prod.id, updatePayload);
              updateProduct(prod.id, updatePayload, Number(prod.stock) || 0).catch((err) =>
                console.error("Background batch expiry update error:", err)
              );
            }}
          />
        </>,
        document.body
      )}
    </motion.div>
  );
}


