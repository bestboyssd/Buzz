import React, { useState } from "react";
import { motion, AnimatePresence, useDragControls } from "motion/react";
import { Image as ImageIcon, X, AlertTriangle } from "lucide-react";
import {
  MAX_PRODUCT_STOCK,
  MAX_BILL_AMOUNT,
  isPerformanceModeEnabled,
} from "../../lib/utils";
import {
  addProduct,
  updateProduct,
  Product,
  logActivity,
  normalizeCostBatches,
  consumeProductCostBatchesForSale,
  restoreProductCostBatchesFromDeletedSale,
} from "../../lib/firestoreHooks";
import { collection, doc } from "firebase/firestore";
import { db } from "../../lib/firebase";
import { Capacitor } from "@capacitor/core";
import { Camera as CapCamera, CameraResultType, CameraSource } from "@capacitor/camera";
import { useGlobalProducts } from "../../lib/ProductsContext";
import { useAuth } from "../../lib/AuthContext";
import { triggerHaptic } from "../../lib/haptics";
import {
  resizeImage,
  processProductImageAutoCenter,
  getImageUrl,
} from "../../lib/imageUtils";
import { normalizeProductCategory } from "../../lib/geminiApi";
import {
  buildInitialStockBatchesForProduct,
  isFrozenCategory,
  normalizeStockBatches,
  reconcileStockBatchesOnManualEdit,
  type ProductUnitMode,
} from "../../lib/batchUtils";
import {
  SHEET_BACKDROP_TRANSITION,
  SHEET_VARIANTS,
  SHEET_ITEM_VARIANTS,
} from "./productSheetAnimations";

export function AddProductModal({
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
  const initialStockPcs = editingProduct ? Math.max(0, Number(editingProduct.stock) || 0) : 0;

  const [name, setName] = useState(editingProduct?.name || "");
  const [price, setPrice] = useState(editingProduct?.price.toString() || "");
  const [stock, setStock] = useState(() => (editingProduct ? String(initialStockPcs) : ""));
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

    const isFrozenCat = isFrozenCategory(category);
    const unitMode: ProductUnitMode = "piece";
    const effectivePackSize = 1;

    const rawStockNum = parseInt(stock, 10);
    if (isNaN(rawStockNum) || rawStockNum < 0) {
      triggerHaptic("error");
      setProductShake(true);
      setTimeout(() => setProductShake(false), 500);
      setFormError("Stock cannot be negative.");
      return;
    }
    const parsedStock = rawStockNum;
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

    const shouldTrack = isFrozenCat || trackBatches || initialHasExistingBatches;
    let nextStockBatches = editingProduct?.stockBatches;
    if (shouldTrack) {
      const existingBatches = Array.isArray(editingProduct?.stockBatches)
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
        nextStockBatches = buildInitialStockBatchesForProduct(
          {
            category: category || "fresh",
            unitMode,
            packSize: effectivePackSize,
            trackBatches: true,
          },
          parsedStock,
          {
            addedAt: editingProduct ? Number(editingProduct.createdAt) || Date.now() : Date.now(),
          }
        ).stockBatches;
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
      ...(shouldTrack ? { trackBatches: true } : { trackBatches: false }),
      ...(shouldTrack && Array.isArray(nextStockBatches)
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
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain custom-scrollbar px-0.5 pt-3 pb-2">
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
                  Price (₹)
                </label>
                <input
                  type="number"
                  min="0.01"
                  max={MAX_BILL_AMOUNT}
                  step="any"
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
                <label className="block text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1 pl-1">
                  Stock (Max {MAX_PRODUCT_STOCK.toLocaleString("en-IN")})
                </label>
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
                    if (!isNaN(num) && num > MAX_PRODUCT_STOCK) {
                      triggerHaptic("warning");
                      setStock(String(MAX_PRODUCT_STOCK));
                      setFormError(`Maximum stock is ${MAX_PRODUCT_STOCK.toLocaleString("en-IN")} pieces.`);
                    } else {
                      setStock(raw);
                    }
                  }}
                  className="glass-input w-full font-mono text-base py-2"
                  placeholder="0"
                />
              </div>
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
    </motion.div>
  );
}
