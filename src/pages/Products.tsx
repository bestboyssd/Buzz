import React, { useState, useRef } from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence, useDragControls } from "motion/react";
import {
  Package,
  Plus,
  Search,
  Image as ImageIcon,
  X,
  Trash2,
  Edit2,
  AlertTriangle,
  Maximize2,
  Minimize2,
  Layers,
  Calendar,
  Clock,
  Sparkles,
} from "lucide-react";
import {
  formatPrice,
  MAX_PRODUCT_STOCK,
  MAX_BILL_AMOUNT,
  useOptimizedTransition,
  useHardwareAcceleration,
  isPerformanceModeEnabled,
} from "../lib/utils";
import {
  addProduct,
  deleteProduct,
  updateProduct,
  Product,
  logActivity,
  normalizeCostBatches,
  consumeProductCostBatchesForSale,
  restoreProductCostBatchesFromDeletedSale,
} from "../lib/firestoreHooks";
import { collection, doc } from "firebase/firestore";
import { db } from "../lib/firebase";
import { Capacitor } from "@capacitor/core";
import { Camera as CapCamera, CameraResultType, CameraSource } from "@capacitor/camera";
import {
  useGlobalProducts,
  getDeletedProductIds,
  getDeletedProductNames,
} from "../lib/ProductsContext";
import { useAuth } from "../lib/AuthContext";
import { triggerHaptic } from "../lib/haptics";
import { resizeImage, processProductImageAutoCenter, base64ToBytes, getImageUrl, preloadProductImages } from "../lib/imageUtils";
import { ProfileMenu } from "../components/ProfileMenu";
import { ProductImagePlaceholder } from "../components/ProductImagePlaceholder";
import { BatchDetailsSheet } from "../components/BatchDetailsSheet";
import { normalizeProductCategory } from "../lib/geminiApi";
import {
  DEFAULT_FROZEN_EXPIRY_DAYS,
  appendStockBatch,
  computeDefaultExpiryAt,
  createStockBatch,
  formatBatchDateShort,
  formatStockWithUnits,
  fromDateInputValue,
  generateDefaultLotNumber,
  getExpiryStatus,
  normalizePackSize,
  normalizeStockBatches,
  normalizeUnitMode,
  reconcileStockBatchesOnManualEdit,
  toDateInputValue,
  type ProductUnitMode,
} from "../lib/batchUtils";

const SHEET_BACKDROP_TRANSITION = {
  duration: 0.22,
  ease: [0.22, 1, 0.36, 1] as const,
};

const SHEET_VARIANTS = {
  hidden: {
    y: "100%",
    opacity: 0.6,
    scale: 0.985,
  },
  visible: {
    y: 0,
    opacity: 1,
    scale: 1,
    transition: {
      type: "spring" as const,
      stiffness: 395,
      damping: 32,
      mass: 0.78,
      staggerChildren: 0.04,
      delayChildren: 0.02,
    },
  },
  exit: {
    y: "104%",
    opacity: 0,
    scale: 0.985,
    transition: {
      duration: 0.19,
      ease: [0.32, 0, 0.67, 0] as const,
    },
  },
};

const SHEET_ITEM_VARIANTS = {
  hidden: {
    opacity: 0,
    y: 12,
    scale: 0.98,
  },
  visible: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: {
      type: "spring" as const,
      stiffness: 430,
      damping: 28,
      mass: 0.7,
    },
  },
  exit: {
    opacity: 0,
    y: 6,
    scale: 0.98,
    transition: {
      duration: 0.11,
      ease: "easeIn" as const,
    },
  },
};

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
      if (s <= 0) out += 1;
      else if (s <= 5) low += 1;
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
      if (rawCat !== "fresh" && rawCat !== "frozen" && rawCat !== "cold drinks") {
        healedProductIdsRef.current.add(p.id);
        const healedCat = normalizeProductCategory(p.category, p.name);
        updateProductOptimistic(p.id, { category: healedCat });
        updateProduct(p.id, { category: healedCat }).catch(() => {});
      }
    });
  }, [products, updateProductOptimistic]);

  const filteredProducts = React.useMemo(() => {
    if (stockFilter === "all") return products;
    return products.filter((p) => {
      const s = Number(p.stock) || 0;
      if (stockFilter === "out") return s <= 0;
      if (stockFilter === "low") return s > 0 && s <= 5;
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
              const isLowStock = pStock > 0 && pStock <= 5;
              const isOutOfStock = pStock === 0;

              return (
                <motion.div
                  key={product.id ? `prod_${product.id}` : `prod_idx_${idx}`}
                  layout={perfMode ? false : "position"}
                  initial={perfMode ? false : { opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  whileHover={perfMode ? undefined : { y: -1.5, scale: 1.006 }}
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
                  className={`bg-white dark:bg-[#1b1f2b] hover:bg-[#f8f5fc] dark:hover:bg-[#222736] transition-[background-color] duration-150 border rounded-[28px] shadow-[0_1px_3px_rgba(15,23,42,0.04)] dark:shadow-none p-3.5 sm:p-4 min-h-[118px] sm:min-h-[124px] flex items-center gap-3.5 overflow-hidden relative group text-slate-800 transform-gpu ${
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

                  <div className="flex-1 min-w-0 flex flex-col justify-center gap-0.5">
                    <h3 className="font-bold text-base sm:text-lg text-slate-900 dark:text-slate-100 truncate leading-snug">
                      {product.name}
                    </h3>

                    {(() => {
                      const uMode = normalizeUnitMode(product.unitMode, product.packSize);
                      const pSize = uMode === "packet" ? normalizePackSize("packet", product.packSize) : 1;
                      const unitInfo = formatStockWithUnits(pStock, uMode, pSize);
                      const unitCombined = unitInfo.isPacket
                        ? `${unitInfo.primary} · ${unitInfo.totalPieces} pcs`
                        : unitInfo.primary;
                      const normalizedBatches =
                        product.trackBatches ||
                        (Array.isArray(product.stockBatches) && product.stockBatches.length > 0)
                          ? normalizeStockBatches(product.stockBatches, pStock)
                          : [];
                      const activeLots = normalizedBatches.filter((b) => (b.remainingQty ?? 0) > 0);
                      const nextLot = activeLots[0];
                      const nextExpiry = nextLot?.expiresAt ? getExpiryStatus(nextLot.expiresAt) : null;

                      return (
                        <>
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
                              : uMode === "packet"
                                ? isLowStock
                                  ? `Low (${unitCombined})`
                                  : unitCombined
                                : isLowStock
                                  ? `Low stock (${pStock})`
                                  : `${pStock} in stock`}
                          </span>

                          <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
                            <span className="text-xs font-medium text-slate-500 dark:text-slate-400 capitalize leading-tight">
                              {normalizeProductCategory(product.category, product.name)}
                            </span>
                            {uMode === "packet" && (
                              <span className="px-1.5 py-0.5 rounded-md bg-violet-500/10 text-violet-700 dark:text-violet-300 text-[10px] font-bold border border-violet-500/20">
                                1 pkt={pSize}
                              </span>
                            )}
                            {(() => {
                              const isFrozenItem =
                                normalizeProductCategory(product.category, product.name) === "frozen";
                              if (
                                activeLots.length === 0 &&
                                normalizedBatches.length === 0 &&
                                !product.trackBatches &&
                                !(isFrozenItem && pStock > 0)
                              ) {
                                return null;
                              }
                              return (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    triggerHaptic("light");
                                    if (activeLots.length === 0 && normalizedBatches.length === 0 && isFrozenItem) {
                                      setEditingProduct(product);
                                    } else {
                                      setViewingBatchesProduct(product);
                                    }
                                  }}
                                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border transition-all cursor-pointer active:scale-95 ${
                                    activeLots.length === 0 && isFrozenItem
                                      ? "bg-cyan-500/12 text-cyan-700 dark:text-cyan-300 border-cyan-500/30 hover:bg-cyan-500/20"
                                      : activeLots.length === 0
                                        ? "bg-slate-500/10 text-slate-600 dark:text-slate-300 border-slate-500/20"
                                        : nextExpiry?.hasExpiry && nextExpiry.tone === "red"
                                        ? "bg-rose-500/12 text-rose-600 dark:text-rose-300 border-rose-500/30"
                                        : nextExpiry?.hasExpiry && nextExpiry.tone === "amber"
                                          ? "bg-amber-500/12 text-amber-700 dark:text-amber-300 border-amber-500/30"
                                          : "bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border-indigo-500/25 hover:bg-indigo-500/20"
                                  }`}
                                >
                                  <Layers size={10} />
                                  <span>
                                    {activeLots.length > 0 ? (
                                      <>
                                        {activeLots.length} {activeLots.length === 1 ? "lot" : "lots"}
                                        {nextLot?.lotNumber ? ` · ${nextLot.lotNumber}` : ""}
                                        {nextExpiry?.hasExpiry
                                          ? ` · ${
                                              nextExpiry.daysLeft < 0
                                                ? "Expired"
                                                : nextExpiry.daysLeft === 0
                                                  ? "Exp today"
                                                  : `${nextExpiry.daysLeft}d`
                                            }`
                                          : ""}
                                      </>
                                    ) : isFrozenItem ? (
                                      "10d std · Set lot"
                                    ) : (
                                      "View lots"
                                    )}
                                  </span>
                                </button>
                              );
                            })()}
                          </div>
                        </>
                      );
                    })()}

                    <span className="font-extrabold text-indigo-600 dark:text-indigo-400 font-mono tabular-nums text-base sm:text-lg leading-tight mt-0.5">
                      ₹{formatPrice(product.price)}
                    </span>
                  </div>

                  {/* Ergonomic 40x40px Action Buttons */}
                  <div className="flex items-center gap-2 pl-2 border-l border-slate-200/70 dark:border-slate-800 shrink-0">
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
            onUpdateBatches={(prod, nextBatches) => {
              if (!prod.id) return;
              const updatePayload: Partial<Product> = {
                trackBatches: true,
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

function AddProductModal({
  onClose,
  editingProduct = null,
  products = [],
}: {
  onClose: () => void;
  editingProduct?: Product | null;
  products: Product[];
}) {
  const { user } = useAuth();
  const { addProductOptimistic, updateProductOptimistic } = useGlobalProducts("");
  const initialUnitMode = normalizeUnitMode(editingProduct?.unitMode, editingProduct?.packSize);
  const initialPackSize =
    initialUnitMode === "packet" ? normalizePackSize("packet", editingProduct?.packSize) : 10;
  const initialStockPcs = editingProduct ? Math.max(0, Number(editingProduct.stock) || 0) : 0;
  const initialUsePacketInput =
    initialUnitMode === "packet" &&
    (!editingProduct || initialStockPcs === 0 || initialStockPcs % initialPackSize === 0);

  const [name, setName] = useState(editingProduct?.name || "");
  const [price, setPrice] = useState(editingProduct?.price.toString() || "");
  const [unitMode, setUnitMode] = useState<ProductUnitMode>(initialUnitMode);
  const [packSizeInput, setPackSizeInput] = useState(String(initialPackSize));
  const [stockInputUnit, setStockInputUnit] = useState<"packet" | "piece">(
    initialUsePacketInput ? "packet" : "piece"
  );
  const [stock, setStock] = useState(() => {
    if (!editingProduct) return "";
    if (initialUsePacketInput) {
      return String(Math.floor(initialStockPcs / initialPackSize));
    }
    return String(initialStockPcs);
  });
  const initialCategory = editingProduct
    ? normalizeProductCategory(editingProduct.category, editingProduct.name)
    : "fresh";
  const initialHasExistingBatches =
    Array.isArray(editingProduct?.stockBatches) && editingProduct!.stockBatches!.length > 0;
  const [category, setCategory] = useState<string>(initialCategory);
  const [trackBatches, setTrackBatches] = useState<boolean>(
    () =>
      initialCategory === "frozen" ||
      Boolean(editingProduct?.trackBatches) ||
      initialHasExistingBatches
  );
  const [draftBatches, setDraftBatches] = useState(() =>
    initialHasExistingBatches
      ? normalizeStockBatches(editingProduct!.stockBatches, Math.max(0, Number(editingProduct?.stock) || 0))
      : []
  );
  const [lotNumber, setLotNumber] = useState<string>(() =>
    generateDefaultLotNumber(editingProduct?.name, Date.now(), editingProduct?.stockBatches)
  );
  const [addedDate, setAddedDate] = useState<string>(() => toDateInputValue(Date.now()));
  const [useExpiry, setUseExpiry] = useState<boolean>(() =>
    initialCategory === "frozen" ? true : true
  );
  const [expiryDate, setExpiryDate] = useState<string>(() =>
    toDateInputValue(computeDefaultExpiryAt(Date.now(), DEFAULT_FROZEN_EXPIRY_DAYS))
  );
  const [customExpiryTouched, setCustomExpiryTouched] = useState<boolean>(false);
  const [image, setImage] = useState<string | undefined>(
    editingProduct ? getImageUrl(editingProduct.image) : undefined
  );
  const [isImageChanged, setIsImageChanged] = useState(false);
  const [isProcessingImage, setIsProcessingImage] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [productShake, setProductShake] = useState(false);
  const [formError, setFormError] = useState("");
  const perfMode = isPerformanceModeEnabled();
  const productDragControls = useDragControls();

  const fileInputRef = React.useRef<HTMLInputElement>(null);

  const processFileToBase64 = async (file: File) => {
    if (!file.type.startsWith("image/")) {
      setFormError("Please select an image file");
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      setFormError("Image must be less than 20MB");
      return;
    }
    setIsProcessingImage(true);
    try {
      const processed = await Promise.race([
        processProductImageAutoCenter(file, 420),
        new Promise<string>((_, reject) =>
          setTimeout(() => reject(new Error("Image processing timed out")), 6000)
        ),
      ]);
      setImage(processed);
      setIsImageChanged(true);
      setFormError("");
    } catch (err) {
      console.error("Image processing failed", err);
      try {
        const resized = await resizeImage(file);
        setImage(resized);
        setIsImageChanged(true);
        setFormError("");
      } catch {
        setFormError("Failed to process image");
      }
    } finally {
      setIsProcessingImage(false);
    }
  };

  const handleImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) {
      await processFileToBase64(file);
    }
  };

  const handlePickProductPhoto = async (e: React.MouseEvent) => {
    if (isProcessingImage) return;
    if (Capacitor.isNativePlatform()) {
      e.preventDefault();
      try {
        const photo = await CapCamera.getPhoto({
          quality: 85,
          allowEditing: false,
          resultType: CameraResultType.DataUrl,
          source: CameraSource.Photos,
        });
        if (photo.dataUrl) {
          setIsProcessingImage(true);
          const res = await fetch(photo.dataUrl);
          const blob = await res.blob();
          const file = new File([blob], "product.jpg", { type: "image/jpeg" });
          await processFileToBase64(file);
        }
      } catch (err: any) {
        const msg = String(err?.message || err || "");
        if (!msg.toLowerCase().includes("cancel")) {
          fileInputRef.current?.click();
        }
      } finally {
        setIsProcessingImage(false);
      }
    }
  };

  const handleSave = async () => {
    if (!name.trim()) {
      triggerHaptic("error");
      setProductShake(true);
      setTimeout(() => setProductShake(false), 500);
      setFormError("Please enter a product name.");
      return;
    }

    const parsedPrice = parseFloat(price);
    if (isNaN(parsedPrice) || parsedPrice <= 0) {
      triggerHaptic("error");
      setProductShake(true);
      setTimeout(() => setProductShake(false), 500);
      setFormError("Price must be greater than zero.");
      return;
    }
    if (parsedPrice > MAX_BILL_AMOUNT) {
      triggerHaptic("error");
      setProductShake(true);
      setTimeout(() => setProductShake(false), 500);
      setFormError(`Price cannot exceed ₹${MAX_BILL_AMOUNT.toLocaleString("en-IN")} (maximum bill limit).`);
      return;
    }

    const effectivePackSize =
      unitMode === "packet" ? normalizePackSize("packet", Number(packSizeInput) || 10) : 1;
    if (unitMode === "packet" && (effectivePackSize < 2 || effectivePackSize > MAX_PRODUCT_STOCK)) {
      triggerHaptic("error");
      setProductShake(true);
      setTimeout(() => setProductShake(false), 500);
      setFormError("Pieces per packet must be between 2 and 10,000.");
      return;
    }

    const rawStockNum = parseInt(stock, 10);
    if (isNaN(rawStockNum) || rawStockNum < 0) {
      triggerHaptic("error");
      setProductShake(true);
      setTimeout(() => setProductShake(false), 500);
      setFormError("Stock cannot be negative.");
      return;
    }
    const parsedStock =
      unitMode === "packet" && stockInputUnit === "packet"
        ? rawStockNum * effectivePackSize
        : rawStockNum;
    if (parsedStock > MAX_PRODUCT_STOCK) {
      triggerHaptic("error");
      setProductShake(true);
      setTimeout(() => setProductShake(false), 500);
      setFormError(`Cannot stock more than ${MAX_PRODUCT_STOCK.toLocaleString("en-IN")} pieces per product.`);
      return;
    }

    if (!user) {
      triggerHaptic("error");
      setProductShake(true);
      setTimeout(() => setProductShake(false), 500);
      setFormError("Authenticating session... Please try again.");
      return;
    }

    if (isSubmitting) return;

    // Check for duplicate names if we are not editing or the name changed
    if (
      !editingProduct ||
      editingProduct.name.toLowerCase().trim() !== name.toLowerCase().trim()
    ) {
      const isDuplicate = products.some(
        (p) => (p.name || "").toLowerCase().trim() === name.toLowerCase().trim()
      );
      if (isDuplicate) {
        triggerHaptic("error");
        setProductShake(true);
        setTimeout(() => setProductShake(false), 500);
        setFormError(
          'A product with this name already exists. Please use "Add Stock" instead.'
        );
        return;
      }
    }

    setIsSubmitting(true);
    triggerHaptic("medium");
    setFormError("");

    const prevStock = editingProduct ? Math.max(0, Number(editingProduct.stock ?? 0)) : undefined;
    let nextCostBatches =
      editingProduct && Array.isArray(editingProduct.costBatches)
        ? editingProduct.costBatches
        : undefined;
    if (editingProduct && prevStock !== undefined && parsedStock !== prevStock) {
      if (parsedStock < prevStock) {
        nextCostBatches = consumeProductCostBatchesForSale(
          editingProduct,
          prevStock - parsedStock
        ).updatedCostBatches;
      } else {
        nextCostBatches = restoreProductCostBatchesFromDeletedSale(
          editingProduct,
          parsedStock - prevStock,
          editingProduct.costPrice
        );
      }
    } else if (nextCostBatches) {
      nextCostBatches = normalizeCostBatches(nextCostBatches, parsedStock);
    }

    let nextStockBatches = editingProduct?.stockBatches;
    if (trackBatches) {
      const existingBatches =
        draftBatches.length > 0
          ? draftBatches
          : Array.isArray(editingProduct?.stockBatches)
            ? editingProduct!.stockBatches!
            : [];
      if (editingProduct && existingBatches.length > 0) {
        if (prevStock !== undefined && parsedStock !== prevStock) {
          nextStockBatches = reconcileStockBatchesOnManualEdit(
            {
              ...editingProduct,
              category: category || editingProduct.category,
              packSize: effectivePackSize,
              unitMode,
              trackBatches: true,
              stockBatches: existingBatches,
            },
            prevStock,
            parsedStock
          );
        } else {
          nextStockBatches = normalizeStockBatches(existingBatches, parsedStock);
        }
      } else if (parsedStock > 0) {
        const addedAtMs = fromDateInputValue(addedDate) || Date.now();
        const isFrozenCat = (category || "").toLowerCase().trim() === "frozen";
        const shouldSetExp = isFrozenCat || useExpiry;
        const expiresAtMs = shouldSetExp
          ? fromDateInputValue(expiryDate) ||
            computeDefaultExpiryAt(addedAtMs, DEFAULT_FROZEN_EXPIRY_DAYS)
          : undefined;
        nextStockBatches = [
          createStockBatch({
            productName: name.trim() || editingProduct?.name,
            qtyPieces: parsedStock,
            packSize: effectivePackSize,
            packetCount:
              effectivePackSize > 1
                ? Math.round((parsedStock / effectivePackSize) * 100) / 100
                : undefined,
            lotNumber:
              lotNumber.trim() ||
              generateDefaultLotNumber(name.trim() || editingProduct?.name, addedAtMs),
            addedAt: addedAtMs,
            ...(expiresAtMs !== undefined ? { expiresAt: expiresAtMs } : {}),
          }),
        ];
      } else {
        nextStockBatches = [];
      }
    }

    const productPayload: Omit<Product, "id"> = {
      name: name.trim(),
      price: parsedPrice,
      stock: parsedStock,
      category: category || "fresh",
      unitMode,
      packSize: effectivePackSize,
      ...(trackBatches ? { trackBatches: true } : { trackBatches: false }),
      ...(trackBatches && Array.isArray(nextStockBatches)
        ? { stockBatches: nextStockBatches }
        : {}),
      createdAt: editingProduct ? (Number(editingProduct.createdAt) || Date.now()) : Date.now(),
      soldCount: editingProduct ? (Number(editingProduct.soldCount) || 0) : 0,
      ...(editingProduct && editingProduct.costPrice !== undefined
        ? { costPrice: editingProduct.costPrice }
        : {}),
      ...(Array.isArray(nextCostBatches)
        ? { costBatches: nextCostBatches }
        : {}),
      image: isImageChanged
        ? (image || "")
        : (editingProduct ? (editingProduct.image || "") : (image || "")),
    };

    try {
      if (editingProduct && editingProduct.id) {
        updateProductOptimistic(editingProduct.id, productPayload);
        updateProduct(editingProduct.id, productPayload, prevStock).catch((err) =>
          console.error("Background product update error:", err)
        );
        if (user) {
          logActivity(
            "stock_modification",
            `Product updated: "${name.trim()}" (Price: ₹${parsedPrice}, Stock: ${parsedStock})`,
            user.uid,
            user.displayName || "Admin",
            user.email || ""
          ).catch((err) => console.error(err));
        }
      } else {
        const newId = doc(collection(db, "products")).id;
        addProductOptimistic({
          id: newId,
          ...productPayload,
        });
        addProduct(productPayload, newId).catch((err) =>
          console.error("Background product add error:", err)
        );
        if (user) {
          logActivity(
            "stock_modification",
            `New product added: "${name.trim()}" with stock of ${parsedStock} (Price: ₹${parsedPrice})`,
            user.uid,
            user.displayName || "Admin",
            user.email || ""
          ).catch((err) => console.error(err));
        }
      }
      triggerHaptic("success");
      onClose();
    } catch (e: any) {
      console.error("Failed to save product:", e);
      let errMsg = "Failed to save product. Please try again.";
      if (e?.message) {
        try {
          const parsed = JSON.parse(e.message);
          errMsg = parsed.error || e.message;
        } catch (_) {
          errMsg = e.message;
        }
      }
      setFormError(errMsg);
      triggerHaptic("error");
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center p-0">
      <motion.div
        initial={perfMode ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={perfMode ? undefined : { opacity: 0 }}
        transition={perfMode ? { duration: 0 } : SHEET_BACKDROP_TRANSITION}
        onClick={onClose}
        className="absolute inset-0 bg-slate-900/45 dark:bg-slate-950/70 backdrop-blur-md transform-gpu"
      />
      <motion.div
        drag="y"
        dragControls={productDragControls}
        dragListener={false}
        dragConstraints={{ top: 0, bottom: 0 }}
        dragElastic={{ top: 0.08, bottom: 0.45 }}
        onDrag={(e, info) => {
          if (info.offset.y < -35 && !productShake) {
            setProductShake(true);
            triggerHaptic("medium");
            setTimeout(() => setProductShake(false), 800);
          }
        }}
        onDragEnd={(e, info) => {
          if (info.offset.y > 85 || (info.offset.y > 40 && info.velocity.y > 400)) {
            onClose();
          }
        }}
        variants={perfMode ? undefined : SHEET_VARIANTS}
        initial={perfMode ? false : "hidden"}
        animate={perfMode ? undefined : "visible"}
        exit={perfMode ? undefined : "exit"}
        className="bg-[#fcf8ff] dark:bg-[#161923] border border-slate-200/80 dark:border-white/[0.08] shadow-2xl w-full max-w-lg p-5 pb-8 sm:pb-6 relative z-10 max-h-[90dvh] flex flex-col rounded-t-[2.5rem] rounded-b-none border-b-0 overflow-visible transform-gpu will-change-transform"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-[calc(100%-2px)] inset-x-[-1px] h-[100dvh] bg-[#fcf8ff] dark:bg-[#161923] border-x border-slate-200/80 dark:border-white/[0.08]"
        />
        <motion.div
          variants={perfMode ? undefined : SHEET_ITEM_VARIANTS}
          onPointerDown={(e) => productDragControls.start(e)}
          className="pt-1 pb-2 -mt-1 cursor-row-resize touch-none select-none shrink-0"
        >
          <motion.div
            animate={
              productShake
                ? { x: [-6, 6, -6, 6, -3, 3, 0], y: [-2, 2, -2, 2, 0] }
                : {}
            }
            transition={{ duration: 0.4 }}
            className="w-12 h-1.5 bg-slate-200 dark:bg-slate-700 rounded-full mx-auto mb-2 shrink-0 sm:hidden"
          />
          <div className="flex justify-between items-center shrink-0">
            <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100">
              {editingProduct ? "Edit Product" : "Add Product"}
            </h2>
            <motion.button
              type="button"
              whileHover={perfMode ? undefined : { scale: 1.06, rotate: 90 }}
              whileTap={perfMode ? undefined : { scale: 0.9 }}
              transition={perfMode ? { duration: 0 } : { type: "spring", stiffness: 420, damping: 24 }}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={onClose}
              className="p-2 bg-slate-100/50 dark:bg-slate-800/50 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-full text-slate-500 dark:text-slate-400 transition-colors shrink-0 cursor-pointer"
            >
              <X size={20} />
            </motion.button>
          </div>
        </motion.div>

        <AnimatePresence initial={false}>
          {formError && (
            <motion.div
              key="product-form-error"
              initial={perfMode ? false : { opacity: 0, y: -8, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={perfMode ? undefined : { opacity: 0, y: -6, scale: 0.97 }}
              transition={perfMode ? { duration: 0 } : { type: "spring", stiffness: 420, damping: 28 }}
              className="p-3 mb-3 bg-red-50 dark:bg-red-500/10 border border-red-200 dark:border-red-900/30 text-red-600 dark:text-red-400 rounded-xl text-xs font-semibold flex items-center justify-between shrink-0"
            >
              <span className="flex items-center gap-2">
                <AlertTriangle size={14} className="shrink-0" />
                {formError}
              </span>
              <button onClick={() => setFormError("")} className="text-red-500 hover:text-red-700">
                <X size={14} />
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        <div className="space-y-2 text-slate-800 dark:text-slate-200 flex-1 min-h-0 flex flex-col justify-between">
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain custom-scrollbar pr-0.5 pb-2">
            <motion.div
              variants={perfMode ? undefined : SHEET_ITEM_VARIANTS}
              className="flex justify-center mb-3.5"
            >
              <div className="relative w-24 h-24">
                <motion.label
                  whileHover={perfMode ? undefined : { scale: 1.03, y: -1 }}
                  whileTap={perfMode ? undefined : { scale: 0.96 }}
                  transition={perfMode ? { duration: 0 } : { type: "spring", stiffness: 420, damping: 25 }}
                  onClick={handlePickProductPhoto}
                  className={`w-24 h-24 rounded-[1.35rem] border-2 border-dashed ${
                    image
                      ? "border-transparent shadow-md"
                      : "border-indigo-200 dark:border-indigo-500/30"
                  } bg-indigo-50/50 dark:bg-indigo-500/10 flex flex-col items-center justify-center text-slate-400 cursor-pointer overflow-hidden relative hover:bg-indigo-50 dark:hover:bg-indigo-500/20 transition-colors transform-gpu`}
                >
                  {image ? (
                    <img
                      src={image}
                      alt="Preview"
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <>
                      {isProcessingImage ? (
                        <span className="animate-spin border-2 border-slate-300 border-t-indigo-600 w-5 h-5 rounded-full"></span>
                      ) : (
                        <>
                          <ImageIcon size={24} className="mb-1 text-indigo-400" />
                          <span className="text-[9px] font-bold uppercase tracking-widest text-indigo-600">
                            Add Photo
                          </span>
                        </>
                      )}
                    </>
                  )}
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={handleImage}
                    disabled={isProcessingImage}
                  />
                </motion.label>
                <AnimatePresence>
                  {image && (
                    <motion.button
                      key="remove-product-photo"
                      type="button"
                      initial={perfMode ? false : { scale: 0, opacity: 0 }}
                      animate={{ scale: 1, opacity: 1 }}
                      exit={perfMode ? undefined : { scale: 0, opacity: 0 }}
                      whileHover={perfMode ? undefined : { scale: 1.1 }}
                      whileTap={perfMode ? undefined : { scale: 0.9 }}
                      onClick={() => {
                        setImage(undefined);
                        setIsImageChanged(true);
                      }}
                      className="absolute -top-2 -right-2 w-6 h-6 flex items-center justify-center bg-white dark:bg-slate-800 text-rose-500 border border-rose-200 dark:border-rose-500/40 rounded-full shadow-md hover:bg-rose-50 transition-colors cursor-pointer z-10"
                      aria-label="Remove product photo"
                    >
                      <X size={12} strokeWidth={2.5} />
                    </motion.button>
                  )}
                </AnimatePresence>
              </div>
            </motion.div>

            <motion.div variants={perfMode ? undefined : SHEET_ITEM_VARIANTS} className="mb-2">
              <label className="block text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1 pl-1">
                Product Name
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="glass-input w-full py-2"
                placeholder="e.g. Premium Wheat"
              />
            </motion.div>

            <motion.div
              variants={perfMode ? undefined : SHEET_ITEM_VARIANTS}
              className="grid grid-cols-2 gap-3 mb-3"
            >
              <div>
                <label className="block text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1 pl-1">
                  Price / Piece (₹)
                </label>
                <input
                  type="number"
                  min="1"
                  max={MAX_BILL_AMOUNT}
                  step="1"
                  value={price}
                  onChange={(e) => {
                    const raw = e.target.value;
                    if (raw === "") {
                      setPrice("");
                      return;
                    }
                    const num = parseFloat(raw);
                    if (!isNaN(num) && num > MAX_BILL_AMOUNT) {
                      triggerHaptic("warning");
                      setPrice(String(MAX_BILL_AMOUNT));
                      setFormError(`Maximum product price is ₹${MAX_BILL_AMOUNT.toLocaleString("en-IN")}.`);
                    } else {
                      setPrice(raw);
                    }
                  }}
                  className="glass-input w-full font-mono text-base py-2"
                  placeholder="0"
                />
              </div>
              <div>
                <div className="flex items-center justify-between mb-1 pl-1 pr-0.5">
                  <label className="block text-[10px] font-bold text-slate-400 uppercase tracking-widest">
                    {unitMode === "packet" && stockInputUnit === "packet"
                      ? "Stock (Packets)"
                      : `Stock (Max ${MAX_PRODUCT_STOCK.toLocaleString("en-IN")})`}
                  </label>
                  {unitMode === "packet" && (
                    <button
                      type="button"
                      onClick={() => {
                        triggerHaptic("selection");
                        const pSize = normalizePackSize("packet", Number(packSizeInput) || 10);
                        const cur = parseInt(stock || "0", 10) || 0;
                        if (stockInputUnit === "packet") {
                          setStock(cur > 0 ? String(cur * pSize) : stock);
                          setStockInputUnit("piece");
                        } else {
                          setStock(cur > 0 ? String(Math.floor(cur / pSize)) : stock);
                          setStockInputUnit("packet");
                        }
                      }}
                      className="text-[10px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                    >
                      {stockInputUnit === "packet" ? "Use pcs" : "Use pkt"}
                    </button>
                  )}
                </div>
                <input
                  type="number"
                  min="0"
                  max={MAX_PRODUCT_STOCK}
                  value={stock}
                  onChange={(e) => {
                    const raw = e.target.value;
                    if (raw === "") {
                      setStock("");
                      return;
                    }
                    const num = parseInt(raw, 10);
                    const mult =
                      unitMode === "packet" && stockInputUnit === "packet"
                        ? normalizePackSize("packet", Number(packSizeInput) || 10)
                        : 1;
                    if (!isNaN(num) && num * mult > MAX_PRODUCT_STOCK) {
                      triggerHaptic("warning");
                      setStock(String(Math.floor(MAX_PRODUCT_STOCK / mult)));
                      setFormError(`Maximum stock is ${MAX_PRODUCT_STOCK.toLocaleString("en-IN")} pieces.`);
                    } else {
                      setStock(raw);
                    }
                  }}
                  className="glass-input w-full font-mono text-base py-2"
                  placeholder={unitMode === "packet" && stockInputUnit === "packet" ? "10" : "0"}
                />
              </div>
            </motion.div>

            {/* Sleek Material-3 Stock Unit Selector (matches Category pill styling) */}
            <motion.div
              variants={perfMode ? undefined : SHEET_ITEM_VARIANTS}
              className="mb-3.5"
            >
              <div className="flex items-center justify-between gap-2 mb-1.5 pl-1 pr-0.5">
                <label className="block text-[10px] font-bold text-slate-400 uppercase tracking-widest">
                  Stock & Packaging Unit
                </label>
                {unitMode === "packet" && (
                  <span className="text-[11px] font-bold text-indigo-600 dark:text-indigo-300 font-mono">
                    {(() => {
                      const pSize = normalizePackSize("packet", Number(packSizeInput) || 10);
                      const rawNum = Math.max(0, parseInt(stock || "0", 10) || 0);
                      const totalPcs = stockInputUnit === "packet" ? rawNum * pSize : rawNum;
                      const unitP = parseFloat(price || "0") || 0;
                      return `= ${totalPcs} pcs${unitP > 0 ? ` · ₹${formatPrice(unitP * pSize)}/pkt` : ""}`;
                    })()}
                  </span>
                )}
              </div>

              <div className="relative grid grid-cols-2 p-1 bg-[#ece6f0]/90 dark:bg-[#161922]/95 border border-slate-200/80 dark:border-white/[0.07] rounded-full select-none">
                <motion.div
                  initial={false}
                  animate={{ x: unitMode === "piece" ? "0%" : "100%" }}
                  transition={
                    perfMode
                      ? { duration: 0 }
                      : { type: "spring", stiffness: 400, damping: 30, mass: 0.65 }
                  }
                  style={{ width: "calc((100% - 8px) / 2)" }}
                  className="absolute top-1 bottom-1 left-1 bg-[#e0e7ff] dark:bg-indigo-500/25 rounded-full border border-indigo-200/70 dark:border-indigo-400/30 shadow-2xs pointer-events-none transform-gpu will-change-transform"
                />
                {(["piece", "packet"] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => {
                      triggerHaptic("selection");
                      setUnitMode(mode);
                      if (mode === "packet") {
                        setStockInputUnit("packet");
                      }
                    }}
                    className={`relative py-2 px-3 rounded-full text-xs sm:text-sm font-bold z-10 transition-colors cursor-pointer ${
                      unitMode === mode
                        ? "text-indigo-950 dark:text-indigo-100"
                        : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200"
                    }`}
                  >
                    {mode === "piece" ? "Pieces (pcs)" : "Packets (pkt)"}
                  </button>
                ))}
              </div>

              {unitMode === "packet" && (
                <div className="mt-2 flex items-center gap-2 flex-wrap px-3 py-2 rounded-2xl bg-indigo-50/70 dark:bg-indigo-500/[0.08] border border-indigo-200/60 dark:border-indigo-400/20">
                  <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                    1 pkt =
                  </span>
                  <input
                    type="number"
                    min="2"
                    max={MAX_PRODUCT_STOCK}
                    value={packSizeInput}
                    onChange={(e) => setPackSizeInput(e.target.value)}
                    className="w-14 glass-input py-1 px-1.5 text-center font-mono text-xs font-bold"
                  />
                  <span className="text-xs text-slate-500 dark:text-slate-400">pcs</span>
                  <div className="ml-auto flex items-center gap-1">
                    {[6, 10, 12, 20].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => {
                          triggerHaptic("light");
                          setPackSizeInput(String(preset));
                        }}
                        className={`px-2 py-0.5 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                          Number(packSizeInput) === preset
                            ? "bg-indigo-600 border-indigo-600 text-white"
                            : "bg-white/80 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300"
                        }`}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </motion.div>

            <motion.div variants={perfMode ? undefined : SHEET_ITEM_VARIANTS} className="mb-3.5">
              <label className="block text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1.5 pl-1">
                Category
              </label>
              <div className="relative grid grid-cols-3 p-1 bg-[#ece6f0]/90 dark:bg-[#161922]/95 border border-slate-200/80 dark:border-white/[0.07] rounded-full select-none">
                <motion.div
                  initial={false}
                  animate={{
                    x: `${
                      category === "fresh"
                        ? 0
                        : category === "frozen"
                        ? 100
                        : 200
                    }%`,
                  }}
                  transition={
                    perfMode
                      ? { duration: 0 }
                      : {
                          type: "spring",
                          stiffness: 400,
                          damping: 30,
                          mass: 0.65,
                        }
                  }
                  style={{ width: "calc((100% - 8px) / 3)" }}
                  className="absolute top-1 bottom-1 left-1 bg-[#e0e7ff] dark:bg-indigo-500/25 rounded-full border border-indigo-200/70 dark:border-indigo-400/30 shadow-2xs pointer-events-none transform-gpu will-change-transform"
                />
                {["fresh", "frozen", "cold drinks"].map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => {
                      triggerHaptic("selection");
                      setCategory(cat);
                      if (cat === "frozen") {
                        setTrackBatches(true);
                        setUseExpiry(true);
                        if (!customExpiryTouched) {
                          const baseMs = fromDateInputValue(addedDate) || Date.now();
                          setExpiryDate(
                            toDateInputValue(
                              computeDefaultExpiryAt(baseMs, DEFAULT_FROZEN_EXPIRY_DAYS)
                            )
                          );
                        }
                      }
                    }}
                    className={`min-w-0 relative py-2.5 px-2 text-xs sm:text-sm font-bold z-10 transition-colors duration-200 outline-none rounded-full whitespace-nowrap cursor-pointer ${
                      category === cat
                        ? "text-indigo-950 dark:text-indigo-100"
                        : "text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200 active:scale-95"
                    }`}
                  >
                    <span className="relative z-20 capitalize tracking-tight truncate block">
                      {cat === "cold drinks" ? "Cold Drinks" : cat}
                    </span>
                  </button>
                ))}
              </div>
            </motion.div>

            {/* Batch, Lot Number & Expiry Date (10d Frozen Standard / Custom Date for Other Categories) */}
            <motion.div
              variants={perfMode ? undefined : SHEET_ITEM_VARIANTS}
              className={`mb-3 rounded-2xl p-3.5 border transition-colors ${
                category === "frozen"
                  ? "bg-gradient-to-br from-cyan-500/[0.06] via-slate-50/90 to-indigo-500/[0.06] dark:from-cyan-500/10 dark:via-slate-900/70 dark:to-indigo-500/10 border-cyan-500/25"
                  : "bg-slate-50/90 dark:bg-slate-900/65 border-slate-200/80 dark:border-white/10"
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5 min-w-0">
                  <div
                    className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 mt-0.5 ${
                      category === "frozen"
                        ? "bg-cyan-500/15 text-cyan-600 dark:text-cyan-300"
                        : "bg-indigo-500/12 text-indigo-600 dark:text-indigo-300"
                    }`}
                  >
                    <Layers size={15} />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <p className="text-xs font-bold text-slate-800 dark:text-slate-100 leading-tight">
                        {category === "frozen"
                          ? "Batch, Lot & 10-Day Expiry"
                          : "Batch, Lot & Expiry Date"}
                      </p>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[9px] font-extrabold uppercase tracking-wider border ${
                          category === "frozen"
                            ? "bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border-cyan-500/30"
                            : "bg-indigo-500/10 text-indigo-600 dark:text-indigo-300 border-indigo-500/20"
                        }`}
                      >
                        {category === "frozen" ? "10d Standard" : "Custom Date"}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug mt-0.5">
                      {category === "frozen"
                        ? "Frozen stock automatically carries a 10-day shelf life with expiry alerts."
                        : "Track lot date & choose any expiry date from the calendar."}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={trackBatches}
                  onClick={() => {
                    triggerHaptic("selection");
                    setTrackBatches((prev) => !prev);
                  }}
                  className={`relative inline-flex items-center w-11 h-6 rounded-full p-0.5 transition-colors cursor-pointer shrink-0 mt-0.5 ${
                    trackBatches ? "bg-indigo-600" : "bg-slate-300 dark:bg-slate-700"
                  }`}
                >
                  <span
                    className={`w-5 h-5 rounded-full bg-white shadow-sm transform transition-transform ${
                      trackBatches ? "translate-x-5" : "translate-x-0"
                    }`}
                  />
                </button>
              </div>

              {trackBatches && (
                <div className="mt-3 pt-3 border-t border-slate-200/70 dark:border-white/10 space-y-2.5">
                  {editingProduct && draftBatches.length > 0 ? (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                        <span>
                          <strong className="text-indigo-600 dark:text-indigo-300">
                            {draftBatches.length}
                          </strong>{" "}
                          active FIFO {draftBatches.length === 1 ? "lot" : "lots"} · edit expiry dates below
                        </span>
                      </div>
                      <div className="space-y-1.5">
                        {draftBatches.map((batchItem) => {
                          const expInfo = getExpiryStatus(batchItem.expiresAt);
                          return (
                            <div
                              key={batchItem.id}
                              className="p-2.5 rounded-xl bg-white/80 dark:bg-slate-950/60 border border-slate-200/80 dark:border-white/10 space-y-1.5"
                            >
                              <div className="flex items-center justify-between gap-2 text-xs">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="px-2 py-0.5 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 font-mono text-[10px] font-bold">
                                    {batchItem.lotNumber}
                                  </span>
                                  <span className="text-slate-600 dark:text-slate-300 font-semibold truncate">
                                    {batchItem.remainingQty} pcs
                                  </span>
                                </div>
                                <span
                                  className={`text-[10px] font-bold ${
                                    expInfo.hasExpiry
                                      ? expInfo.tone === "red"
                                        ? "text-rose-500"
                                        : expInfo.tone === "amber"
                                          ? "text-amber-500"
                                          : "text-emerald-600 dark:text-emerald-400"
                                      : "text-slate-400"
                                  }`}
                                >
                                  {expInfo.hasExpiry ? expInfo.label : "No expiry"}
                                </span>
                              </div>
                              <div className="flex items-center gap-1.5">
                                <input
                                  type="date"
                                  value={batchItem.expiresAt ? toDateInputValue(batchItem.expiresAt) : ""}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setDraftBatches((prev) =>
                                      prev.map((b) => {
                                        if (b.id !== batchItem.id) return b;
                                        if (!val) {
                                          const copy = { ...b };
                                          delete copy.expiresAt;
                                          return copy;
                                        }
                                        return {
                                          ...b,
                                          expiresAt: fromDateInputValue(
                                            val,
                                            computeDefaultExpiryAt(b.addedAt || Date.now(), DEFAULT_FROZEN_EXPIRY_DAYS)
                                          ),
                                        };
                                      })
                                    );
                                  }}
                                  className="glass-input flex-1 py-1 px-2 text-xs font-semibold [color-scheme:light] dark:[color-scheme:dark]"
                                />
                                {category === "frozen" && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      triggerHaptic("light");
                                      setDraftBatches((prev) =>
                                        prev.map((b) =>
                                          b.id === batchItem.id
                                            ? {
                                                ...b,
                                                expiresAt: computeDefaultExpiryAt(
                                                  b.addedAt || Date.now(),
                                                  DEFAULT_FROZEN_EXPIRY_DAYS
                                                ),
                                              }
                                            : b
                                        )
                                      );
                                    }}
                                    className="px-2 py-1 rounded-lg bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 text-[10px] font-bold border border-cyan-500/25 cursor-pointer shrink-0"
                                  >
                                    10d Std
                                  </button>
                                )}
                                {category !== "frozen" && batchItem.expiresAt && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      triggerHaptic("light");
                                      setDraftBatches((prev) =>
                                        prev.map((b) => {
                                          if (b.id !== batchItem.id) return b;
                                          const copy = { ...b };
                                          delete copy.expiresAt;
                                          return copy;
                                        })
                                      );
                                    }}
                                    className="px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-500 text-[10px] font-bold border border-slate-200 dark:border-slate-700 cursor-pointer shrink-0"
                                  >
                                    Clear
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="grid grid-cols-2 gap-2.5">
                        <div>
                          <label className="block text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1 pl-0.5">
                            Lot Number
                          </label>
                          <input
                            type="text"
                            value={lotNumber}
                            onChange={(e) => setLotNumber(e.target.value.toUpperCase())}
                            placeholder="LOT-3011-01"
                            className="glass-input w-full py-1.5 px-2.5 font-mono text-xs font-bold"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1 pl-0.5">
                            Added Date
                          </label>
                          <input
                            type="date"
                            value={addedDate}
                            onChange={(e) => {
                              const nextAdded = e.target.value;
                              setAddedDate(nextAdded);
                              if (!customExpiryTouched) {
                                const baseMs = fromDateInputValue(nextAdded) || Date.now();
                                setExpiryDate(
                                  toDateInputValue(
                                    computeDefaultExpiryAt(baseMs, DEFAULT_FROZEN_EXPIRY_DAYS)
                                  )
                                );
                              }
                            }}
                            className="glass-input w-full py-1.5 px-2.5 text-xs font-semibold [color-scheme:light] dark:[color-scheme:dark]"
                          />
                        </div>
                      </div>

                      <div className="rounded-xl p-2.5 bg-white/75 dark:bg-slate-950/60 border border-slate-200/70 dark:border-white/10 space-y-2">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="flex items-center gap-1.5">
                            <Calendar size={13} className="text-indigo-500" />
                            <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
                              {category === "frozen" ? "Standard Expiry Date" : "Select Expiry Date"}
                            </span>
                          </div>
                          {category !== "frozen" && (
                            <button
                              type="button"
                              onClick={() => {
                                triggerHaptic("light");
                                setUseExpiry((prev) => !prev);
                              }}
                              className={`px-2 py-0.5 rounded-full text-[10px] font-bold border cursor-pointer transition-colors ${
                                useExpiry
                                  ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                                  : "bg-slate-200/70 dark:bg-slate-800 text-slate-500 border-slate-300/60 dark:border-slate-700"
                              }`}
                            >
                              {useExpiry ? "Date Enabled" : "No Expiry"}
                            </button>
                          )}
                        </div>

                        {(category === "frozen" || useExpiry) && (
                          <div className="space-y-2">
                            <div className="flex items-center gap-2">
                              <input
                                type="date"
                                value={expiryDate}
                                onChange={(e) => {
                                  setCustomExpiryTouched(true);
                                  setExpiryDate(e.target.value);
                                }}
                                className="glass-input flex-1 py-1.5 px-2.5 text-xs font-bold [color-scheme:light] dark:[color-scheme:dark]"
                              />
                              <span className="px-2 py-1.5 rounded-xl bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 text-[11px] font-bold border border-indigo-500/20 whitespace-nowrap">
                                {(() => {
                                  const st = getExpiryStatus(fromDateInputValue(expiryDate));
                                  return st.hasExpiry ? st.label : `${DEFAULT_FROZEN_EXPIRY_DAYS}d`;
                                })()}
                              </span>
                            </div>

                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="text-[10px] font-semibold text-slate-400 mr-0.5">
                                Quick set:
                              </span>
                              {(category === "frozen" ? [10, 7, 15, 30] : [3, 5, 7, 10, 30]).map(
                                (days) => (
                                  <button
                                    key={days}
                                    type="button"
                                    onClick={() => {
                                      triggerHaptic("light");
                                      setCustomExpiryTouched(days !== DEFAULT_FROZEN_EXPIRY_DAYS);
                                      const baseMs = fromDateInputValue(addedDate) || Date.now();
                                      setExpiryDate(
                                        toDateInputValue(computeDefaultExpiryAt(baseMs, days))
                                      );
                                    }}
                                    className={`px-2 py-0.5 rounded-lg text-[10px] font-bold border transition-colors cursor-pointer ${
                                      days === DEFAULT_FROZEN_EXPIRY_DAYS && category === "frozen"
                                        ? "bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border-cyan-500/30"
                                        : "bg-slate-100 dark:bg-slate-800 hover:bg-indigo-500/15 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700"
                                    }`}
                                  >
                                    +{days}d{days === 10 && category === "frozen" ? " Std" : ""}
                                  </button>
                                )
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    </>
                  )}
                </div>
              )}
            </motion.div>
          </div>

          <motion.div
            variants={perfMode ? undefined : SHEET_ITEM_VARIANTS}
            className="pt-2 bg-transparent shrink-0"
          >
            <motion.button
              whileHover={isSubmitting || perfMode ? undefined : { scale: 1.01, y: -1 }}
              whileTap={isSubmitting || perfMode ? undefined : { scale: 0.975, y: 1 }}
              disabled={isSubmitting}
              onClick={() => {
                if (!isSubmitting) {
                  triggerHaptic("heavy");
                  handleSave();
                }
              }}
              className={`w-full text-white font-bold uppercase tracking-widest py-3 rounded-xl shadow-lg transition-colors cursor-pointer transform-gpu ${
                isSubmitting
                  ? "bg-indigo-400 cursor-not-allowed shadow-none"
                  : "bg-indigo-600 shadow-indigo-600/30 hover:bg-indigo-700"
              }`}
            >
              {isSubmitting
                ? "Saving..."
                : editingProduct
                ? "Save Changes"
                : "Save Product"}
            </motion.button>
          </motion.div>
        </div>
      </motion.div>
    </div>
  );
}

function AddStockModal({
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
  const [inputUnit, setInputUnit] = useState<"packet" | "piece">(() => {
    if (!initialProductId) return "piece";
    const found = products.find((p) => p.id === initialProductId);
    return normalizeUnitMode(found?.unitMode) === "packet" ? "packet" : "piece";
  });
  const [recordBatch, setRecordBatch] = useState<boolean>(() => {
    if (!initialProductId) return false;
    const found = products.find((p) => p.id === initialProductId);
    return Boolean(
      found?.trackBatches ||
        (Array.isArray(found?.stockBatches) && found.stockBatches.length > 0)
    );
  });
  const [lotNumber, setLotNumber] = useState<string>(() => {
    const found = initialProductId ? products.find((p) => p.id === initialProductId) : undefined;
    return generateDefaultLotNumber(found?.name, Date.now(), found?.stockBatches);
  });
  const [addedDate, setAddedDate] = useState<string>(() => toDateInputValue(Date.now()));
  const [useExpiry, setUseExpiry] = useState<boolean>(true);
  const [expiryDate, setExpiryDate] = useState<string>(() =>
    toDateInputValue(computeDefaultExpiryAt(Date.now(), DEFAULT_FROZEN_EXPIRY_DAYS))
  );
  const [customExpiryTouched, setCustomExpiryTouched] = useState<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [pullState, setPullState] = useState<"half" | "full">("half");
  const [searchQuery, setSearchQuery] = useState("");
  const [isMobile, setIsMobile] = useState(false);
  const [stockError, setStockError] = useState("");
  const perfMode = isPerformanceModeEnabled();
  const stockDragControls = useDragControls();

  React.useEffect(() => {
    if (selectedProducts.length === 1) {
      const only = selectedProducts[0];
      const uMode = normalizeUnitMode(only.unitMode);
      setInputUnit(uMode === "packet" ? "packet" : "piece");
      const isFrozenSel = normalizeProductCategory(only.category, only.name) === "frozen";
      const hasBatches =
        Boolean(only.trackBatches) ||
        (Array.isArray(only.stockBatches) && only.stockBatches.length > 0);
      if (isFrozenSel || hasBatches) {
        setRecordBatch(true);
        if (isFrozenSel) setUseExpiry(true);
      }
      setLotNumber(generateDefaultLotNumber(only.name, Date.now(), only.stockBatches));
    } else if (selectedProducts.length > 1) {
      const anyPacket = selectedProducts.some((p) => normalizeUnitMode(p.unitMode) === "packet");
      if (!anyPacket) setInputUnit("piece");
      const anyFrozen = selectedProducts.some(
        (p) => normalizeProductCategory(p.category, p.name) === "frozen"
      );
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

  const hasPacketSelection = selectedProducts.some(
    (p) => normalizeUnitMode(p.unitMode) === "packet"
  );

  const computePiecesToAddForProduct = (product: Product, rawCount: number) => {
    if (inputUnit === "packet" && normalizeUnitMode(product.unitMode, product.packSize) === "packet") {
      return rawCount * normalizePackSize("packet", product.packSize);
    }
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

        const lotStr =
          lotNumber.trim() ||
          generateDefaultLotNumber(product.name, addedAtMs, product.stockBatches);
        const prodPackSize =
          normalizeUnitMode(product.unitMode, product.packSize) === "packet"
            ? normalizePackSize("packet", product.packSize)
            : undefined;
        const nextBatches = shouldTrackBatch
          ? appendStockBatch(
              product.stockBatches,
              createStockBatch({
                productName: product.name,
                qtyPieces: piecesToAdd,
                packSize: prodPackSize,
                packetCount:
                  prodPackSize && prodPackSize > 1
                    ? Math.round((piecesToAdd / prodPackSize) * 100) / 100
                    : undefined,
                lotNumber: lotStr,
                addedAt: addedAtMs,
                ...(prodExpiresAtMs !== undefined ? { expiresAt: prodExpiresAtMs } : {}),
                existingBatches: product.stockBatches,
              })
            )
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
          const lotNote = shouldTrackBatch
            ? ` [Lot ${lotStr}${
                expiresAtMs ? `, Exp ${formatBatchDateShort(expiresAtMs)}` : ""
              }]`
            : "";
          logActivity(
            "stock_modification",
            `Bulk added ${piecesToAdd} pcs to stock of "${product.name}" (New stock: ${newStock})${lotNote}`,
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
    <div className="fixed inset-0 z-[70] flex items-end justify-center p-0">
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
                            {(() => {
                              const uInfo = formatStockWithUnits(p.stock, p.unitMode, p.packSize);
                              return normalizeUnitMode(p.unitMode, p.packSize) === "packet"
                                ? `${uInfo.primary} · ${p.stock} pcs`
                                : `Stock: ${p.stock} pcs`;
                            })()}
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
                            {(["packet", "piece"] as const).map((u) => (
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
                                {u === "packet" ? "Packets" : "Pieces"}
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
                      {hasPacketSelection && inputUnit === "packet" && selectedProducts.length === 1 && (
                        <p className="mt-1.5 text-[11px] font-semibold text-indigo-600 dark:text-indigo-300 font-mono">
                          +{parseInt(amount || "0", 10) || 0} pkt = +
                          {computePiecesToAddForProduct(
                            selectedProducts[0],
                            Math.max(0, parseInt(amount || "0", 10) || 0)
                          )}{" "}
                          pcs (1 pkt = {normalizePackSize("packet", selectedProducts[0].packSize)} pcs)
                        </p>
                      )}
                    </div>

                    {/* Optional Batch / Lot / 10-Day Frozen or Custom Expiry Date */}
                    {(() => {
                      const hasFrozenSelected = selectedProducts.some(
                        (p) => normalizeProductCategory(p.category, p.name) === "frozen"
                      );
                      return (
                        <div
                          className={`p-3 rounded-2xl border ${
                            hasFrozenSelected
                              ? "bg-gradient-to-br from-cyan-500/[0.06] via-slate-50/90 to-indigo-500/[0.06] dark:from-cyan-500/10 dark:via-slate-900/60 dark:to-indigo-500/10 border-cyan-500/25"
                              : "bg-slate-50/80 dark:bg-slate-900/50 border-slate-200/70 dark:border-slate-800/70"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <Layers
                                size={14}
                                className={hasFrozenSelected ? "text-cyan-500 shrink-0" : "text-indigo-500 shrink-0"}
                              />
                              <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                                <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
                                  {hasFrozenSelected
                                    ? "Lot & 10-Day Frozen Expiry"
                                    : "Record Lot & Expiry Date"}
                                </span>
                                {hasFrozenSelected && (
                                  <span className="px-1.5 py-0.5 rounded-full bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 text-[9px] font-extrabold uppercase tracking-wider border border-cyan-500/25">
                                    10d Std
                                  </span>
                                )}
                              </div>
                            </div>
                            <button
                              type="button"
                              role="switch"
                              aria-checked={recordBatch}
                              onClick={() => {
                                triggerHaptic("selection");
                                setRecordBatch((prev) => !prev);
                              }}
                              className={`relative inline-flex items-center w-10 h-5 rounded-full p-0.5 transition-colors cursor-pointer shrink-0 ${
                                recordBatch ? "bg-indigo-600" : "bg-slate-300 dark:bg-slate-700"
                              }`}
                            >
                              <span
                                className={`w-4 h-4 rounded-full bg-white shadow-sm transform transition-transform ${
                                  recordBatch ? "translate-x-5" : "translate-x-0"
                                }`}
                              />
                            </button>
                          </div>

                          {recordBatch && (
                            <div className="mt-2.5 pt-2.5 border-t border-slate-200/70 dark:border-white/10 space-y-2">
                              <div className="grid grid-cols-2 gap-2">
                                <div>
                                  <label className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-0.5">
                                    Lot No.
                                  </label>
                                  <input
                                    type="text"
                                    value={lotNumber}
                                    onChange={(e) => setLotNumber(e.target.value.toUpperCase())}
                                    className="glass-input w-full py-1.5 px-2.5 font-mono text-xs font-bold"
                                    placeholder="LOT-3011-02"
                                  />
                                </div>
                                <div>
                                  <label className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-0.5">
                                    Added Date
                                  </label>
                                  <input
                                    type="date"
                                    value={addedDate}
                                    onChange={(e) => {
                                      const nextAdded = e.target.value;
                                      setAddedDate(nextAdded);
                                      if (!customExpiryTouched) {
                                        const baseMs = fromDateInputValue(nextAdded) || Date.now();
                                        setExpiryDate(
                                          toDateInputValue(
                                            computeDefaultExpiryAt(baseMs, DEFAULT_FROZEN_EXPIRY_DAYS)
                                          )
                                        );
                                      }
                                    }}
                                    className="glass-input w-full py-1.5 px-2 text-xs font-semibold [color-scheme:light] dark:[color-scheme:dark]"
                                  />
                                </div>
                              </div>

                              <div className="space-y-1.5">
                                <div className="flex items-center justify-between gap-2 flex-wrap">
                                  <div className="flex items-center gap-1.5">
                                    <Calendar size={12} className="text-indigo-500" />
                                    <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                                      {hasFrozenSelected ? "Frozen Expiry Date" : "Select Expiry Date"}
                                    </span>
                                  </div>
                                  {!hasFrozenSelected && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        triggerHaptic("light");
                                        setUseExpiry((prev) => !prev);
                                      }}
                                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold border cursor-pointer ${
                                        useExpiry
                                          ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                                          : "bg-slate-200/70 dark:bg-slate-800 text-slate-500 border-slate-300/60"
                                      }`}
                                    >
                                      {useExpiry ? "Date Enabled" : "No Expiry"}
                                    </button>
                                  )}
                                </div>

                                {(hasFrozenSelected || useExpiry) && (
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <input
                                      type="date"
                                      value={expiryDate}
                                      onChange={(e) => {
                                        setCustomExpiryTouched(true);
                                        setExpiryDate(e.target.value);
                                      }}
                                      className="glass-input flex-1 min-w-[130px] py-1 px-2 text-xs font-semibold [color-scheme:light] dark:[color-scheme:dark]"
                                    />
                                    <div className="flex items-center gap-1">
                                      {(hasFrozenSelected ? [10, 7, 15] : [3, 7, 10, 30]).map((days) => (
                                        <button
                                          key={days}
                                          type="button"
                                          onClick={() => {
                                            triggerHaptic("light");
                                            setCustomExpiryTouched(days !== DEFAULT_FROZEN_EXPIRY_DAYS);
                                            const baseMs = fromDateInputValue(addedDate) || Date.now();
                                            setExpiryDate(
                                              toDateInputValue(computeDefaultExpiryAt(baseMs, days))
                                            );
                                          }}
                                          className={`px-1.5 py-1 rounded-lg text-[10px] font-bold border cursor-pointer ${
                                            days === 10 && hasFrozenSelected
                                              ? "bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border-cyan-500/30"
                                              : "bg-indigo-500/10 text-indigo-600 dark:text-indigo-300 border-indigo-500/20"
                                          }`}
                                        >
                                          +{days}d
                                        </button>
                                      ))}
                                    </div>
                                  </div>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })()}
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
    </div>
  );
}

