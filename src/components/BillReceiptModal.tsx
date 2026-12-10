import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { useNavigate } from 'react-router-dom';
import {
  X,
  Trash2,
  Edit2,
  Printer,
  CheckCircle2,
  ChevronDown,
  Receipt,
  AlertTriangle,
  PauseCircle,
  User,
  Phone,
  FileText,
  Link2,
  Check,
} from 'lucide-react';
import { useCart } from '../lib/CartContext';
import {
  Bill,
  Product,
  deleteBillAndRestoreStock,
  logActivity,
  putBillOnHold,
  saveBillUdhaarDetails,
  settleHoldBill,
  computePartialUdharInputPair,
} from '../lib/firestoreHooks';
import { useAuth } from '../lib/AuthContext';
import { triggerHaptic } from '../lib/haptics';
import { formatPrice, isPerformanceModeEnabled } from '../lib/utils';
import {
  PrinterState,
  getPrinterState,
  subscribePrinterState,
  connectRealPrinter,
  sendEscPosToConnectedPrinter,
} from '../lib/printerManager';
import {
  buildThermalReceiptHtml,
  formatReceiptDateDMY,
  getReceiptPaymentStatus,
  isBillOnUdhar,
} from '../lib/receiptHelpers';

interface BillReceiptModalProps {
  selectedBill: Bill;
  onClose: () => void;
  products: Product[];
}

const formatDateToDMY = formatReceiptDateDMY;

/**
 * Triggers a clean, isolated 58mm/80mm thermal receipt print job using an
 * offscreen iframe (with automatic fallback to window.print()).
 */
function triggerIsolatedThermalPrint(bill: Bill): boolean {
  try {
    const existingFrame = document.getElementById('smartpos-print-iframe') as HTMLIFrameElement | null;
    if (existingFrame && existingFrame.parentNode) {
      existingFrame.parentNode.removeChild(existingFrame);
    }

    const shortId = bill.id?.slice(-6).toUpperCase() || '000000';
    const html = buildThermalReceiptHtml(bill);

    const androidBridge = typeof window !== 'undefined' ? (window as any).AndroidExporter : null;
    if (androidBridge && typeof androidBridge.printHtml === 'function') {
      try {
        return Boolean(androidBridge.printHtml(`Receipt_${shortId}`, html));
      } catch (e) {
        console.warn('Android native print bridge fallback:', e);
      }
    }

    const iframe = document.createElement('iframe');
    iframe.id = 'smartpos-print-iframe';
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '1px';
    iframe.style.height = '1px';
    iframe.style.border = '0';
    iframe.style.opacity = '0.01';
    iframe.style.pointerEvents = 'none';
    document.body.appendChild(iframe);

    const doc = iframe.contentWindow?.document || iframe.contentDocument;
    if (!doc || !iframe.contentWindow) {
      window.print();
      return true;
    }

    doc.open();
    doc.write(html);
    doc.close();

    // Invoke print immediately while user gesture activation is active
    try {
      iframe.contentWindow.focus();
      iframe.contentWindow.print();
    } catch {
      try {
        window.print();
      } catch {}
    }

    return true;
  } catch (err) {
    console.warn('Iframe print fallback to window.print():', err);
    try {
      window.print();
      return true;
    } catch {
      return false;
    }
  }
}

export function BillReceiptModal({
  selectedBill,
  onClose,
  products,
}: BillReceiptModalProps) {
  const [confirming, setConfirming] = useState(false);
  const [printStage, setPrintStage] = useState<
    'idle' | 'disconnected' | 'formatting' | 'dispatched'
  >('idle');
  const [reprintCount, setReprintCount] = useState(0);
  const [showHelp, setShowHelp] = useState(false);
  const [actionError, setActionError] = useState('');
  const [printerState, setPrinterState] = useState<PrinterState>(() =>
    getPrinterState()
  );
  const [liveBill, setLiveBill] = useState<Bill>(selectedBill);
  const liveBillRef = useRef<Bill>(selectedBill);
  const localMutationGuardRef = useRef<{ billId: string; isUdhar: boolean; at: number } | null>(null);
  liveBillRef.current = liveBill;
  const [editingUdhaar, setEditingUdhaar] = useState(false);
  const [udhaarError, setUdhaarError] = useState('');
  const customerNameInputRef = useRef<HTMLInputElement | null>(null);
  const [customerName, setCustomerName] = useState(
    selectedBill.customerName === 'Walk-in Customer' ? '' : selectedBill.customerName || ''
  );
  const [customerPhone, setCustomerPhone] = useState(selectedBill.customerPhone || '');
  const [udhaarNote, setUdhaarNote] = useState(selectedBill.udhaarNote || '');
  const [udharPaidInput, setUdharPaidInput] = useState(() => {
    const paid = Number(selectedBill.udharPaidAmount) || 0;
    return paid > 0 ? String(paid) : '';
  });
  const [savingUdhaar, setSavingUdhaar] = useState(false);
  const { setCart, setEditingBill } = useCart();
  const navigate = useNavigate();
  const { user, isRealAdmin } = useAuth();
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    const guard = localMutationGuardRef.current;
    // Ignore stale parent prop snapshots for the same bill right after a local Put-on-Udhar / Settle mutation
    if (
      guard &&
      guard.billId === selectedBill.id &&
      Date.now() - guard.at < 8000 &&
      isBillOnUdhar(selectedBill) !== guard.isUdhar
    ) {
      return;
    }
    setLiveBill(selectedBill);
    liveBillRef.current = selectedBill;
    setCustomerName(
      selectedBill.customerName === 'Walk-in Customer' ? '' : selectedBill.customerName || ''
    );
    setCustomerPhone(selectedBill.customerPhone || '');
    setUdhaarNote(selectedBill.udhaarNote || '');
    const billTot = Math.max(0, Number(selectedBill.total) || 0);
    const paid = Number(selectedBill.udharPaidAmount) || 0;
    const safePaid = paid > 0 && paid < billTot ? paid : 0;
    setUdharPaidInput(safePaid > 0 ? String(safePaid) : '');
    setUdhaarError('');
  }, [selectedBill]);

  const handleSaveUdhaar = async () => {
    if (savingUdhaar) return;
    const trimmedName = customerName.trim();
    if (!trimmedName) {
      triggerHaptic('error');
      setUdhaarError('Customer name is required to put a bill on Udhar.');
      customerNameInputRef.current?.focus();
      return;
    }
    const billTot = Math.max(0, Number(liveBillRef.current.total) || 0);
    const parsedPaid = Math.max(0, Math.round((Number(udharPaidInput) || 0) * 100) / 100);
    if (billTot > 0 && parsedPaid >= billTot) {
      triggerHaptic('error');
      setUdhaarError(`Paid Now must be less than the bill total (₹${formatPrice(billTot)}).`);
      return;
    }
    const computedUdharAmount = Math.max(0, Math.round((billTot - parsedPaid) * 100) / 100);
    setUdhaarError('');
    setActionError('');
    setSavingUdhaar(true);
    triggerHaptic('medium');
    try {
      const updated = await saveBillUdhaarDetails(
        liveBillRef.current,
        {
          isHold: true,
          customerName: trimmedName,
          customerPhone: customerPhone.trim(),
          udhaarNote: udhaarNote.trim(),
          paidAmount: parsedPaid,
          udharAmount: computedUdharAmount,
          linkToOtherCosts: true,
          costCategory: 'borrow',
        },
        user?.uid
      );
      localMutationGuardRef.current = {
        billId: String(updated.id || liveBillRef.current.id || ''),
        isUdhar: true,
        at: Date.now(),
      };
      liveBillRef.current = updated;
      setLiveBill(updated);
      setEditingUdhaar(false);
      triggerHaptic('success');
    } catch (e: any) {
      setUdhaarError(e.message || 'Could not update Udhar details.');
    } finally {
      setSavingUdhaar(false);
    }
  };

  const handleSettleBill = async () => {
    if (savingUdhaar) return;
    setSavingUdhaar(true);
    triggerHaptic('heavy');
    try {
      const settled = await settleHoldBill(liveBillRef.current);
      localMutationGuardRef.current = {
        billId: String(settled.id || liveBillRef.current.id || ''),
        isUdhar: false,
        at: Date.now(),
      };
      liveBillRef.current = settled;
      setLiveBill(settled);
      setCustomerName('');
      setCustomerPhone('');
      setUdhaarNote('');
      setEditingUdhaar(false);
      triggerHaptic('success');
    } catch (e: any) {
      setActionError(e.message || 'Could not settle bill.');
    } finally {
      setSavingUdhaar(false);
    }
  };

  useEffect(() => {
    const unsub = subscribePrinterState((state) => {
      setPrinterState(state);
    });
    const handleAndroidBack = (e: Event) => {
      e.preventDefault();
      if (editingUdhaar) {
        setEditingUdhaar(false);
        setUdhaarError('');
      } else {
        onClose();
      }
    };
    window.addEventListener('androidBackPress', handleAndroidBack);
    return () => {
      unsub();
      window.removeEventListener('androidBackPress', handleAndroidBack);
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, [onClose, editingUdhaar]);

  const startThermalPrintSequence = () => {
    const livePrinter = getPrinterState();
    if (!livePrinter.connected) {
      setPrintStage('disconnected');
      return;
    }
    setReprintCount((c) => c + 1);
    setPrintStage('formatting');
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(async () => {
      if (!getPrinterState().connected) {
        setPrintStage('disconnected');
        return;
      }
      triggerHaptic('success');
      setPrintStage('dispatched');
      const currentBill = liveBillRef.current;
      const sentDirect = await sendEscPosToConnectedPrinter(currentBill);
      if (!sentDirect) {
        triggerIsolatedThermalPrint(currentBill);
      }
    }, 550);
  };

  const handlePrintAgain = async () => {
    if (printStage === 'formatting') return;
    if (!getPrinterState().connected) {
      triggerHaptic('error');
      setPrintStage('disconnected');
      return;
    }
    triggerHaptic('heavy');
    setReprintCount((c) => c + 1);
    setPrintStage('formatting');

    // Trigger print / ESC-POS dispatch and replay formatting animation
    const currentBill = liveBillRef.current;
    const sentDirect = await sendEscPosToConnectedPrinter(currentBill);
    if (!sentDirect) {
      triggerIsolatedThermalPrint(currentBill);
    }

    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      triggerHaptic('success');
      setPrintStage('dispatched');
    }, 500);
  };

  const handlePrint = () => {
    if (printStage === 'formatting') return;
    triggerHaptic('heavy');

    if (!getPrinterState().connected) {
      triggerHaptic('error');
      setPrintStage('disconnected');
      return;
    }

    startThermalPrintSequence();
  };

  const handleDelete = () => {
    if (!liveBill.id) return;
    if (!isRealAdmin) {
      triggerHaptic('error');
      setConfirming(false);
      setActionError('Access Denied: Only permanent Administrators can delete bills.');
      return;
    }
    triggerHaptic('success');

    deleteBillAndRestoreStock(
      liveBill.id,
      liveBill.items,
      liveBill.linkedOtherCostId
    ).catch((err) => {
      console.error('Failed to delete bill in background:', err);
    });

    if (user) {
      logActivity(
        'delete_bill',
        `Deleted transaction bill #${liveBill.id} (Total: ₹${formatPrice(liveBill.total)}). Restored items to stock.`,
        user.uid,
        user.displayName || 'User',
        user.email || ''
      ).catch((err) => console.error('Failed to log delete activity:', err));
    }
    onClose();
  };

  const handleEdit = () => {
    if (!liveBill.id) return;
    triggerHaptic('medium');

    try {
      putBillOnHold(liveBill.id, liveBill.items, liveBill.status).catch((err) => {
        console.error('Failed to put bill on hold in background:', err);
      });

      const newCart = (liveBill.items || []).map((item) => {
        const product = products.find((p) => p.id === item.productId);
        const safePrice = Number(item.price ?? product?.price) || 0;
        const productData: Product = product
          ? { ...product, price: safePrice }
          : {
              id: item.productId || `deleted_${Date.now()}`,
              name: item.name || 'Restored Item',
              price: safePrice,
              stock: 0,
              createdAt: Date.now(),
              category: 'Other',
            };
        return { product: productData, quantity: Math.max(1, Number(item.quantity) || 1) };
      });

      if (user) {
        logActivity(
          'edit_bill',
          `Initiated edit of transaction bill #${liveBill.id} (Total: ₹${formatPrice(liveBill.total)}). Bill placed on hold.`,
          user.uid,
          user.displayName || 'User',
          user.email || ''
        ).catch((err) => console.error('Failed to log edit activity:', err));
      }

      setCart(newCart);
      setEditingBill(liveBill);
      onClose();
      navigate('/');
    } catch (e: any) {
      console.error('Failed to edit bill:', e);
      setActionError(e.message || 'Failed to edit bill. Please try again.');
    }
  };

  const shortId = liveBill.id?.slice(-6).toUpperCase() || '000000';
  const totalUnits = (liveBill.items || []).reduce(
    (sum, item) => sum + (Number(item.quantity) || 0),
    0
  );
  const livePaymentStatus = getReceiptPaymentStatus(liveBill);

  const perfMode = isPerformanceModeEnabled();

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 receipt-print-portal">
      {/* Backdrop */}
      <motion.div
        initial={perfMode ? false : { opacity: 0 }}
        animate={perfMode ? { opacity: 1 } : { opacity: 1, transition: { duration: 0.24, ease: [0.22, 1, 0.36, 1] } }}
        exit={perfMode ? undefined : { opacity: 0, transition: { duration: 0.18, ease: [0.4, 0, 1, 1] } }}
        onClick={onClose}
        className="absolute inset-0 bg-slate-950/60 dark:bg-slate-950/75 backdrop-blur-md no-print"
      />

      {/* Modal Container */}
      <motion.div
        initial={perfMode ? false : { scale: 0.93, opacity: 0, y: 16 }}
        animate={
          perfMode
            ? { scale: 1, opacity: 1, y: 0 }
            : {
                scale: 1,
                opacity: 1,
                y: 0,
                transition: { type: 'spring', stiffness: 490, damping: 32, mass: 0.66 },
              }
        }
        exit={
          perfMode
            ? undefined
            : {
                scale: 0.94,
                opacity: 0,
                y: 10,
                transition: { duration: 0.16, ease: [0.32, 0.72, 0, 1] },
              }
        }
        style={{ transformOrigin: 'center center' }}
        className="w-full max-w-md bg-white dark:bg-[#151822] border border-slate-200/90 dark:border-white/[0.08] shadow-2xl relative z-10 max-h-[90vh] overflow-hidden flex flex-col rounded-[2rem] no-print transform-gpu"
      >
        {/* Top Modal Bar */}
        <div className="px-5 pt-4 pb-3 flex justify-between items-center border-b border-slate-100 dark:border-white/[0.06] shrink-0">
          <div className="flex items-center gap-2.5">
            <motion.div
              initial={{ scale: 0.8, rotate: -8 }}
              animate={{ scale: 1, rotate: 0 }}
              transition={{ type: 'spring', stiffness: 500, damping: 24 }}
              className="w-9 h-9 rounded-xl bg-indigo-50 dark:bg-indigo-500/15 flex items-center justify-center text-indigo-600 dark:text-indigo-400"
            >
              <Receipt size={18} />
            </motion.div>
            <div>
              <h2 className="text-base font-extrabold text-slate-900 dark:text-slate-100 leading-tight">
                Receipt Details
              </h2>
              <p className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                #{shortId} · {totalUnits} {totalUnits === 1 ? 'unit' : 'units'}
              </p>
            </div>
          </div>
          <motion.button
            type="button"
            whileHover={{ scale: 1.06, rotate: 90 }}
            whileTap={{ scale: 0.9 }}
            transition={{ type: 'spring', stiffness: 500, damping: 24 }}
            onClick={() => {
              triggerHaptic('light');
              onClose();
            }}
            aria-label="Close receipt details"
            className="w-9 h-9 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800/80 dark:hover:bg-slate-700 rounded-full flex items-center justify-center text-slate-500 dark:text-slate-400 transition-colors cursor-pointer"
          >
            <X size={18} />
          </motion.button>
        </div>

        {/* Body Content: Switches cleanly between Receipt View and Thermal Print Stage */}
        <div className="flex-1 overflow-hidden px-4 sm:px-5 pt-3.5 pb-4 flex flex-col">
          <AnimatePresence mode="wait">
            {printStage === 'disconnected' ? (
              <motion.div
                key="printer-disconnected-stage"
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                transition={{ duration: 0.2 }}
                className="py-6 flex flex-col items-center justify-center text-center"
              >
                <div className="w-14 h-14 rounded-2xl bg-amber-500/12 dark:bg-amber-500/15 border border-amber-500/25 flex items-center justify-center text-amber-500 mb-4">
                  <AlertTriangle size={28} />
                </div>
                <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                  No Thermal Printer Connected
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 max-w-xs mt-1 mb-5 leading-relaxed">
                  {printerState.error
                    ? printerState.error
                    : `Connect a physical Bluetooth or USB thermal printer before printing receipt #${shortId}.`}
                </p>
                <div className="flex flex-col gap-2.5 w-full max-w-xs">
                  <button
                    type="button"
                    disabled={printerState.connecting}
                    onClick={async () => {
                      triggerHaptic('medium');
                      const ok = await connectRealPrinter();
                      if (ok) {
                        triggerHaptic('success');
                        startThermalPrintSequence();
                      } else {
                        triggerHaptic('error');
                      }
                    }}
                    className="w-full py-3 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-sm shadow-indigo-600/20 transition-colors cursor-pointer"
                  >
                    {printerState.connecting
                      ? 'Searching for Printer...'
                      : 'Pair Bluetooth / USB Printer'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      triggerHaptic('light');
                      setPrintStage('idle');
                    }}
                    className="w-full py-2.5 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-xl text-xs font-bold transition-colors cursor-pointer"
                  >
                    Back to Receipt
                  </button>
                </div>
              </motion.div>
            ) : printStage !== 'idle' ? (
              <motion.div
                key="thermal-print-stage"
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                transition={{ duration: 0.22 }}
                className="py-4 flex flex-col items-center justify-center text-center"
              >
                {/* Realistic Animated Thermal Printer & Sliding Ticket */}
                <div className="w-full max-w-[260px] mx-auto mb-5 flex flex-col items-center">
                  {/* Printer Head Slot */}
                  <div className="w-full h-7 rounded-t-2xl bg-slate-800 dark:bg-slate-700 px-4 flex items-center justify-between shadow-md relative z-20">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`w-2 h-2 rounded-full ${
                          printStage === 'formatting' ? 'bg-amber-400' : 'bg-emerald-400'
                        }`}
                      />
                      <span className="text-[10px] font-mono font-bold text-slate-300 uppercase tracking-wider">
                        80mm Thermal
                      </span>
                    </div>
                    <Printer size={13} className="text-slate-300" />
                  </div>
                  <div className="w-[94%] h-2 bg-slate-950 rounded-b-md relative z-20 shadow-inner" />

                  {/* Sliding Paper Ticket */}
                  <div className="w-[88%] overflow-hidden -mt-1 relative z-10">
                    <motion.div
                      key={`ticket-slip-${reprintCount}`}
                      initial={{ y: -90, opacity: 0.4 }}
                      animate={{ y: 0, opacity: 1 }}
                      transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
                      className="bg-amber-50/70 dark:bg-slate-900 border-x border-b border-slate-200 dark:border-slate-700/80 rounded-b-2xl p-4 shadow-md text-left font-mono"
                    >
                      <div className="text-center border-b border-dashed border-slate-300 dark:border-slate-700 pb-2 mb-2.5">
                        <p className="text-xs font-extrabold text-slate-900 dark:text-white tracking-wider">
                          SmartRooti
                        </p>
                        <p className="text-[10px] text-slate-500 dark:text-slate-400">
                          #{shortId} · {formatDateToDMY(liveBill.date)}
                        </p>
                      </div>
                      <div className="space-y-1.5 mb-2.5">
                        {(liveBill.items || []).slice(0, 3).map((it, i) => (
                          <div
                            key={i}
                            className="flex justify-between text-[11px] text-slate-700 dark:text-slate-300"
                          >
                            <span className="truncate pr-2">
                              {it.quantity}× {it.name}
                            </span>
                            <span className="font-bold shrink-0">
                              ₹{formatPrice((Number(it.quantity) || 0) * (Number(it.price) || 0))}
                            </span>
                          </div>
                        ))}
                        {(liveBill.items || []).length > 3 && (
                          <p className="text-[10px] text-slate-400">
                            +{(liveBill.items || []).length - 3} more items
                          </p>
                        )}
                      </div>
                      <div className="border-t border-dashed border-slate-300 dark:border-slate-700 pt-2 space-y-1">
                        {livePaymentStatus.isPartialUdhar && (
                          <>
                            <div className="flex justify-between items-baseline text-[10px]">
                              <span className="font-semibold text-slate-500 dark:text-slate-400">Bill Total</span>
                              <span className="font-bold text-slate-700 dark:text-slate-300">₹{formatPrice(liveBill.total)}</span>
                            </div>
                            <div className="flex justify-between items-baseline text-[10px]">
                              <span className="font-semibold text-emerald-600 dark:text-emerald-400">Paid Now</span>
                              <span className="font-bold text-emerald-600 dark:text-emerald-400">₹{formatPrice(livePaymentStatus.paidAmount)}</span>
                            </div>
                          </>
                        )}
                        <div className="flex justify-between items-baseline">
                          <span className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400">
                            {livePaymentStatus.totalLabel}
                          </span>
                          <span className="text-sm font-extrabold text-indigo-600 dark:text-indigo-400">
                            ₹{formatPrice(livePaymentStatus.isUdhar ? livePaymentStatus.udharAmount : liveBill.total)}
                          </span>
                        </div>
                      </div>
                    </motion.div>
                  </div>
                </div>

                {/* Progress & Status Copy */}
                {printStage === 'formatting' ? (
                  <div className="w-full max-w-xs space-y-2.5">
                    <div className="w-full h-1.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                      <motion.div
                        initial={{ width: '15%' }}
                        animate={{ width: '100%' }}
                        transition={{ duration: 0.45, ease: 'easeInOut' }}
                        className="h-full bg-indigo-600 dark:bg-indigo-400 rounded-full"
                      />
                    </div>
                    <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                      Formatting Thermal Receipt...
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Building 58mm / 80mm ticket slip for #{shortId}
                    </p>
                  </div>
                ) : (
                  <motion.div
                    initial={{ opacity: 0, scale: 0.96 }}
                    animate={{ opacity: 1, scale: 1 }}
                    className="w-full space-y-4"
                  >
                    <div className="inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 text-xs font-extrabold">
                      <CheckCircle2 size={16} />
                      <span>Print Dialog Ready</span>
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 max-w-xs mx-auto leading-relaxed">
                      Select your paired Bluetooth / USB thermal printer or Save as PDF in the system print prompt.
                    </p>
                    <div className="flex items-center gap-2.5 pt-1">
                      <button
                        type="button"
                        onClick={handlePrintAgain}
                        className="flex-1 py-2.5 px-4 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 active:scale-95 text-slate-800 dark:text-slate-200 text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer"
                      >
                        <Printer size={14} />
                        <span>Print Again</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          triggerHaptic('light');
                          setPrintStage('idle');
                        }}
                        className="flex-1 py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 active:scale-95 text-white text-xs font-bold transition-all cursor-pointer"
                      >
                        Back to Receipt
                      </button>
                    </div>
                  </motion.div>
                )}
              </motion.div>
            ) : (
              <motion.div
                key="receipt-details-stage"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.15 }}
                className="flex flex-col flex-1 min-h-0"
              >
                {actionError && (
                  <div className="mb-3 p-2.5 rounded-xl bg-red-50 dark:bg-red-500/10 border border-red-200 dark:border-red-500/20 text-red-600 dark:text-red-400 text-xs font-semibold flex items-center justify-between shrink-0">
                    <span>{actionError}</span>
                    <button
                      type="button"
                      onClick={() => setActionError('')}
                      className="text-xs font-bold underline ml-2"
                    >
                      Dismiss
                    </button>
                  </div>
                )}

                {/* Crisp Paper Receipt Preview Card */}
                <div className="rounded-2xl bg-slate-50/90 dark:bg-slate-900/80 border border-slate-200/80 dark:border-white/[0.07] p-3.5 mb-2.5 flex flex-col min-h-0 shrink">
                  <div className="pb-3 mb-2.5 border-b border-dashed border-slate-200 dark:border-slate-800 shrink-0">
                    {/* Row 1: Single Status Badge + Timestamp */}
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-semibold tracking-tight ${
                          livePaymentStatus.isUdhar
                            ? 'bg-amber-500/12 text-amber-600 dark:text-amber-400 border border-amber-500/20'
                            : livePaymentStatus.isOnHold
                            ? 'bg-indigo-500/12 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20'
                            : 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20'
                        }`}
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                            livePaymentStatus.isUdhar
                              ? 'bg-amber-500 dark:bg-amber-400'
                              : livePaymentStatus.isOnHold
                              ? 'bg-indigo-500 dark:bg-indigo-400'
                              : 'bg-emerald-500 dark:bg-emerald-400'
                          }`}
                        />
                        <span>
                          {livePaymentStatus.isPartialUdhar
                            ? 'Partial Udhar'
                            : livePaymentStatus.isUdhar
                            ? 'Udhar due'
                            : livePaymentStatus.isOnHold
                            ? 'On hold'
                            : 'Total paid'}
                        </span>
                      </span>

                      <span className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums shrink-0">
                        {formatDateToDMY(liveBill.date)} ·{' '}
                        {new Date(liveBill.date).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>

                    {/* Row 2: Hero Amount & Label */}
                    <div className="mt-3 flex items-baseline justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                          {livePaymentStatus.isPartialUdhar
                            ? 'Udhar balance due'
                            : livePaymentStatus.isUdhar
                            ? 'Unpaid Udhar total'
                            : 'Total amount paid'}
                        </p>
                        {liveBill.linkedOtherCostId && (
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                            Synced to Other Costs ledger
                          </p>
                        )}
                      </div>
                      <p
                        className={`text-2xl sm:text-[26px] leading-none font-extrabold font-mono tabular-nums tracking-tight shrink-0 ${
                          livePaymentStatus.isUdhar
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-slate-900 dark:text-white'
                        }`}
                      >
                        ₹{formatPrice(livePaymentStatus.isUdhar ? livePaymentStatus.udharAmount : liveBill.total)}
                      </p>
                    </div>

                    {/* Row 3: Structured 3-Column Financial Split (Partial Udhar only) */}
                    {livePaymentStatus.isPartialUdhar && (
                      <div className="mt-3 grid grid-cols-3 divide-x divide-slate-200/80 dark:divide-white/[0.06] rounded-xl bg-white/80 dark:bg-slate-950/60 border border-slate-200/80 dark:border-white/[0.06] py-2">
                        <div className="px-2.5">
                          <p className="text-[10px] font-medium text-slate-500 dark:text-slate-400">
                            Bill total
                          </p>
                          <p className="text-xs font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                            ₹{formatPrice(liveBill.total)}
                          </p>
                        </div>
                        <div className="px-2.5">
                          <p className="text-[10px] font-medium text-slate-500 dark:text-slate-400">
                            Paid now
                          </p>
                          <p className="text-xs font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400 mt-0.5">
                            ₹{formatPrice(livePaymentStatus.paidAmount)}
                          </p>
                        </div>
                        <div className="px-2.5">
                          <p className="text-[10px] font-medium text-slate-500 dark:text-slate-400">
                            Udhar due
                          </p>
                          <p className="text-xs font-bold font-mono tabular-nums text-amber-600 dark:text-amber-400 mt-0.5">
                            ₹{formatPrice(livePaymentStatus.udharAmount)}
                          </p>
                        </div>
                      </div>
                    )}

                    {/* Row 4: Customer Details */}
                    {livePaymentStatus.isUdhar &&
                      (liveBill.customerName || liveBill.customerPhone || liveBill.udhaarNote) && (
                        <div className="mt-2.5 pt-2.5 border-t border-slate-200/70 dark:border-white/[0.06] flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs">
                          {liveBill.customerName && (
                            <span className="inline-flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-200">
                              <User size={13} className="text-slate-400 dark:text-slate-500 shrink-0" />
                              <span>{liveBill.customerName}</span>
                            </span>
                          )}
                          {liveBill.customerPhone && (
                            <a
                              href={`tel:${liveBill.customerPhone}`}
                              className="inline-flex items-center gap-1 font-mono tabular-nums font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
                            >
                              <Phone size={12} />
                              <span>{liveBill.customerPhone}</span>
                            </a>
                          )}
                          {liveBill.udhaarNote && (
                            <span className="w-full text-[11px] text-slate-500 dark:text-slate-400">
                              Note: {liveBill.udhaarNote}
                            </span>
                          )}
                        </div>
                      )}
                  </div>

                  {/* Line Items */}
                  <div
                    className={`space-y-2 overflow-y-auto pr-0.5 ${
                      showHelp ? 'max-h-24' : 'max-h-36'
                    }`}
                  >
                    {(liveBill.items || []).map((item, idx) => (
                      <motion.div
                        key={idx}
                        initial={perfMode ? false : { opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={
                          perfMode
                            ? { duration: 0 }
                            : {
                                type: 'spring',
                                stiffness: 500,
                                damping: 32,
                                delay: Math.min(idx * 0.035, 0.2),
                              }
                        }
                        className="flex justify-between items-start gap-3 text-xs py-0.5 border-b border-slate-200/50 dark:border-white/[0.04] last:border-b-0"
                      >
                        <div className="min-w-0">
                          <p className="font-bold text-slate-900 dark:text-slate-100 truncate">
                            {item.name}
                          </p>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5">
                            {item.quantity} × ₹{formatPrice(item.price)}
                          </p>
                        </div>
                        <span className="font-mono tabular-nums font-bold text-slate-900 dark:text-slate-100 shrink-0">
                          ₹{formatPrice((Number(item.quantity) || 0) * (Number(item.price) || 0))}
                        </span>
                      </motion.div>
                    ))}
                  </div>
                </div>

                {/* Put on Udhar Button Row */}
                <div className="mb-2.5 shrink-0">
                  <div className="flex items-center gap-2">
                    <motion.button
                      type="button"
                      whileHover={{ scale: 1.015, y: -1 }}
                      whileTap={{ scale: 0.96 }}
                      transition={{ type: 'spring', stiffness: 500, damping: 26 }}
                      onClick={() => {
                        triggerHaptic('selection');
                        setUdhaarError('');
                        setEditingUdhaar(true);
                      }}
                      className="flex-1 py-2.5 px-3 rounded-xl bg-amber-500/12 hover:bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-500/25 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <User size={14} />
                      <span>
                        {livePaymentStatus.isUdhar ? 'Edit Udhar' : 'Put on Udhar'}
                      </span>
                    </motion.button>
                    {livePaymentStatus.isUdhar && (
                      <motion.button
                        type="button"
                        whileHover={{ scale: 1.015, y: -1 }}
                        whileTap={{ scale: 0.96 }}
                        transition={{ type: 'spring', stiffness: 500, damping: 26 }}
                        disabled={savingUdhaar}
                        onClick={handleSettleBill}
                        className="flex-1 py-2.5 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 shadow-xs transition-colors cursor-pointer"
                      >
                        <Check size={14} />
                        <span>Settle Udhar</span>
                      </motion.button>
                    )}
                  </div>
                </div>

                {/* Expandable Bluetooth/Thermal Printer Guide */}
                <div className="mb-2.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      triggerHaptic('light');
                      setShowHelp(!showHelp);
                    }}
                    className="w-full flex items-center justify-between text-left text-xs font-bold text-indigo-600 dark:text-indigo-400 py-1 px-1 cursor-pointer"
                  >
                    <span>How to print to a Bluetooth / Thermal Printer?</span>
                    <ChevronDown
                      size={15}
                      className={`transition-transform duration-200 ${
                        showHelp ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                  <AnimatePresence>
                    {showHelp && (
                      <motion.div
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ type: 'spring', stiffness: 440, damping: 32 }}
                        className="overflow-hidden mt-1 text-[10.5px] text-slate-500 dark:text-slate-400 leading-snug bg-slate-50 dark:bg-slate-900/90 p-2.5 rounded-xl border border-slate-200/60 dark:border-slate-800 space-y-1"
                      >
                        <p className="font-bold text-slate-700 dark:text-slate-300">
                          58mm / 80mm Thermal Printer Setup:
                        </p>
                        <ol className="list-decimal pl-4 space-y-0.5">
                          <li>Pair your Bluetooth thermal printer in phone Settings.</li>
                          <li>
                            Install a print service plugin such as{' '}
                            <strong className="text-indigo-600 dark:text-indigo-400">RawBT</strong>{' '}
                            or{' '}
                            <strong className="text-indigo-600 dark:text-indigo-400">
                              Thermal Print Service
                            </strong>
                            .
                          </li>
                          <li>
                            Tap <strong>Print</strong> below and select your printer from the
                            system dialog.
                          </li>
                        </ol>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>

                {/* Action Footer */}
                <AnimatePresence mode="wait" initial={false}>
                  {confirming ? (
                    <motion.div
                      key="confirm-delete-footer"
                      initial={{ opacity: 0, y: 8, scale: 0.98 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, y: 6, scale: 0.98 }}
                      transition={{ type: 'spring', stiffness: 500, damping: 30 }}
                      className="mt-auto pt-2.5 border-t border-red-500/20 text-center shrink-0"
                    >
                      <p className="mb-2.5 text-xs font-bold text-red-600 dark:text-red-400">
                        Delete this bill and restore items to stock?
                      </p>
                      <div className="grid grid-cols-2 gap-2.5">
                        <motion.button
                          type="button"
                          whileHover={{ scale: 1.015 }}
                          whileTap={{ scale: 0.96 }}
                          onClick={() => setConfirming(false)}
                          className="py-2.5 rounded-xl text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-bold transition-colors cursor-pointer"
                        >
                          Cancel
                        </motion.button>
                        <motion.button
                          type="button"
                          whileHover={{ scale: 1.015 }}
                          whileTap={{ scale: 0.96 }}
                          onClick={handleDelete}
                          className="py-2.5 rounded-xl text-white bg-red-600 hover:bg-red-700 text-xs font-bold transition-colors shadow-sm shadow-red-600/20 cursor-pointer"
                        >
                          Confirm Delete
                        </motion.button>
                      </div>
                    </motion.div>
                  ) : (
                    <motion.div
                      key="standard-action-footer"
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -6 }}
                      transition={{ duration: 0.16 }}
                      className="mt-auto grid grid-cols-3 gap-2.5 pt-1 shrink-0"
                    >
                      <motion.button
                        type="button"
                        whileHover={{ scale: 1.02, y: -1 }}
                        whileTap={{ scale: 0.94 }}
                        transition={{ type: 'spring', stiffness: 500, damping: 26 }}
                        onClick={handleEdit}
                        className="flex items-center justify-center gap-1.5 py-3 rounded-xl text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-500/15 hover:bg-indigo-100 dark:hover:bg-indigo-500/25 text-xs font-bold transition-colors cursor-pointer"
                      >
                        <Edit2 size={15} />
                        <span>Edit</span>
                      </motion.button>
                      <motion.button
                        type="button"
                        whileHover={{ scale: 1.02, y: -1 }}
                        whileTap={{ scale: 0.94 }}
                        transition={{ type: 'spring', stiffness: 500, damping: 26 }}
                        onClick={handlePrint}
                        className="flex items-center justify-center gap-1.5 py-3 rounded-xl text-white bg-indigo-600 hover:bg-indigo-700 text-xs font-bold transition-colors shadow-sm shadow-indigo-600/25 cursor-pointer"
                      >
                        <Printer size={15} />
                        <span>Print</span>
                      </motion.button>
                      <motion.button
                        type="button"
                        disabled={!isRealAdmin}
                        title={!isRealAdmin ? 'Only Administrators can delete bills' : 'Delete bill'}
                        whileHover={isRealAdmin ? { scale: 1.02, y: -1 } : undefined}
                        whileTap={isRealAdmin ? { scale: 0.94 } : undefined}
                        transition={{ type: 'spring', stiffness: 500, damping: 26 }}
                        onClick={() => {
                          if (!isRealAdmin) return;
                          triggerHaptic('medium');
                          setConfirming(true);
                        }}
                        className="flex items-center justify-center gap-1.5 py-3 rounded-xl text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-500/15 hover:bg-red-100 dark:hover:bg-red-500/25 text-xs font-bold transition-colors cursor-pointer disabled:opacity-35 disabled:pointer-events-none"
                      >
                        <Trash2 size={15} />
                        <span>Delete</span>
                      </motion.button>
                    </motion.div>
                  )}
                </AnimatePresence>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </motion.div>

      {/* Standalone Put on Udhar Modal (Identical to Checkout / Cart Udhar Modal) */}
      <AnimatePresence>
        {editingUdhaar && (
          <div className="fixed inset-0 z-[120] flex items-center justify-center p-2.5 sm:p-4 no-print">
            <motion.div
              initial={perfMode ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={perfMode ? undefined : { opacity: 0 }}
              transition={perfMode ? { duration: 0 } : { duration: 0.2 }}
              onClick={() => {
                setUdhaarError('');
                setEditingUdhaar(false);
              }}
              className="absolute inset-0 bg-slate-950/65 backdrop-blur-md"
            />
            <motion.div
              initial={
                perfMode
                  ? false
                  : { scale: 0.92, opacity: 0, y: 16 }
              }
              animate={{
                scale: 1,
                opacity: 1,
                y: 0,
                transition: perfMode
                  ? { duration: 0 }
                  : {
                      type: 'spring',
                      stiffness: 490,
                      damping: 32,
                      mass: 0.66,
                    },
              }}
              exit={
                perfMode
                  ? undefined
                  : {
                      scale: 0.94,
                      opacity: 0,
                      y: 10,
                      transition: { duration: 0.16, ease: [0.32, 0.72, 0, 1] },
                    }
              }
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md bg-white dark:bg-[#151822] border border-slate-200/90 dark:border-white/[0.08] rounded-[2rem] shadow-2xl relative z-10 flex flex-col max-h-[calc(100dvh-1.25rem)] overflow-hidden transform-gpu"
            >
              {/* Fixed Modal Header */}
              <div className="shrink-0 flex items-center justify-between px-5 pt-4 pb-3 border-b border-slate-100 dark:border-white/[0.06]">
                <div className="flex items-center gap-2.5">
                  <motion.div
                    initial={{ scale: 0.8, rotate: -10 }}
                    animate={{ scale: 1, rotate: 0 }}
                    transition={{ type: 'spring', stiffness: 500, damping: 24 }}
                    className="w-9 h-9 rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0"
                  >
                    <User size={19} />
                  </motion.div>
                  <div>
                    <h3 className="text-base font-extrabold text-slate-900 dark:text-white leading-tight">
                      {livePaymentStatus.isUdhar ? 'Edit Udhar Details' : 'Put on Udhar'}
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 font-medium">
                      Bill Total:{' '}
                      <span className="font-mono font-bold text-slate-700 dark:text-slate-200">
                        ₹{formatPrice(Number(liveBill.total) || 0)}
                      </span>{' '}
                      · Udhar Due:{' '}
                      <span className="font-mono font-bold text-amber-600 dark:text-amber-400">
                        ₹{formatPrice(
                          Math.max(
                            0,
                            (Number(liveBill.total) || 0) - (Number(udharPaidInput) || 0)
                          )
                        )}
                      </span>
                    </p>
                  </div>
                </div>
                <motion.button
                  type="button"
                  whileHover={{ scale: 1.06, rotate: 90 }}
                  whileTap={{ scale: 0.9 }}
                  transition={{ type: 'spring', stiffness: 500, damping: 24 }}
                  onClick={() => {
                    setUdhaarError('');
                    setEditingUdhaar(false);
                  }}
                  className="w-8 h-8 rounded-full bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-500 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors cursor-pointer shrink-0"
                >
                  <X size={16} />
                </motion.button>
              </div>

              {/* Scrollable Form Body */}
              <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-5 py-3.5 space-y-2.5">
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                    Customer Name (Required)
                  </label>
                  <div className="relative">
                    <User
                      size={15}
                      className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400"
                    />
                    <input
                      ref={customerNameInputRef}
                      type="text"
                      required
                      value={customerName}
                      onChange={(e) => {
                        setCustomerName(e.target.value);
                        if (udhaarError) setUdhaarError('');
                      }}
                      placeholder="e.g. Rahul Sharma"
                      className={`w-full pl-9 pr-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-900 border ${
                        udhaarError
                          ? 'border-red-500 focus:ring-red-500/40'
                          : 'border-slate-200 dark:border-slate-800 focus:ring-amber-500/40'
                      } text-xs font-bold text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2`}
                    />
                  </div>
                  {udhaarError && (
                    <p className="mt-1.5 text-[11px] font-bold text-red-500 dark:text-red-400">
                      {udhaarError}
                    </p>
                  )}
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                    Phone Number (Optional)
                  </label>
                  <div className="relative">
                    <Phone
                      size={15}
                      className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400"
                    />
                    <input
                      type="tel"
                      inputMode="tel"
                      value={customerPhone}
                      onChange={(e) =>
                        setCustomerPhone(e.target.value.replace(/[^0-9+\-\s]/g, ''))
                      }
                      placeholder="e.g. 9876543210"
                      className="w-full pl-9 pr-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs font-mono font-bold text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-amber-500/40"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                    Udhar Note (Optional)
                  </label>
                  <div className="relative">
                    <FileText
                      size={15}
                      className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400"
                    />
                    <input
                      type="text"
                      value={udhaarNote}
                      onChange={(e) => setUdhaarNote(e.target.value)}
                      placeholder="e.g. Will pay on Friday evening"
                      className="w-full pl-9 pr-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-amber-500/40"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                    Paid Now (₹) — Optional Partial Payment
                  </label>
                  <div className="grid grid-cols-2 gap-2.5 items-stretch">
                    <label className="flex flex-col justify-between px-3 py-2.5 rounded-xl bg-emerald-500/[0.06] dark:bg-emerald-500/[0.08] border border-emerald-500/25 focus-within:border-emerald-500 focus-within:ring-2 focus-within:ring-emerald-500/30 transition-[border-color,box-shadow] cursor-text">
                      <span className="text-[10px] font-bold text-emerald-700 dark:text-emerald-400 leading-tight mb-1">
                        Paid Now
                      </span>
                      <div className="flex items-baseline gap-1">
                        <span className="text-xs font-mono font-extrabold text-emerald-600 dark:text-emerald-400 select-none">
                          ₹
                        </span>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={udharPaidInput}
                          onChange={(e) => {
                            const billTot = Math.max(0, Number(liveBill.total) || 0);
                            const res = computePartialUdharInputPair(billTot, 'paid', e.target.value, true);
                            if (res.wasClamped) {
                              triggerHaptic('warning');
                            }
                            setUdharPaidInput(res.paidInput);
                            if (udhaarError) setUdhaarError('');
                          }}
                          placeholder="0 (Full Udhar)"
                          className="w-full min-w-0 bg-transparent text-xs font-mono tabular-nums font-extrabold text-slate-900 dark:text-white placeholder:text-slate-400/80 dark:placeholder:text-slate-500 focus:outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                        />
                      </div>
                    </label>
                    <div className="flex flex-col justify-between px-3 py-2.5 rounded-xl bg-amber-500/[0.08] dark:bg-amber-500/[0.1] border border-amber-500/25">
                      <span className="text-[10px] font-bold text-amber-700 dark:text-amber-400 leading-tight mb-1">
                        Remaining On Udhar
                      </span>
                      <span className="text-xs font-mono font-extrabold text-amber-600 dark:text-amber-400 tabular-nums">
                        ₹{formatPrice(
                          Math.max(
                            0,
                            (Number(liveBill.total) || 0) - (Number(udharPaidInput) || 0)
                          )
                        )}
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Pinned Symmetrical Action Footer */}
              <div className="shrink-0 px-5 py-3.5 border-t border-slate-100 dark:border-white/[0.06] bg-white dark:bg-[#151822] grid grid-cols-2 gap-2.5">
                <motion.button
                  type="button"
                  whileHover={{ scale: 1.015 }}
                  whileTap={{ scale: 0.96 }}
                  transition={{ type: 'spring', stiffness: 500, damping: 26 }}
                  onClick={() => {
                    setUdhaarError('');
                    setEditingUdhaar(false);
                  }}
                  className="h-11 w-full px-3 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 text-xs font-bold transition-colors cursor-pointer flex items-center justify-center whitespace-nowrap"
                >
                  Cancel
                </motion.button>
                <motion.button
                  type="button"
                  whileHover={{ scale: 1.015, y: -1 }}
                  whileTap={{ scale: 0.96 }}
                  transition={{ type: 'spring', stiffness: 500, damping: 26 }}
                  disabled={savingUdhaar}
                  onClick={handleSaveUdhaar}
                  className="h-11 w-full px-3 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-extrabold shadow-md shadow-amber-500/20 transition-colors cursor-pointer disabled:opacity-60 font-mono tabular-nums flex items-center justify-center whitespace-nowrap overflow-hidden"
                >
                  <span className="truncate">
                    {savingUdhaar
                      ? 'Saving...'
                      : (Number(udharPaidInput) || 0) > 0
                        ? `Save · ₹${formatPrice(
                            Math.max(
                              0,
                              (Number(liveBill.total) || 0) - (Number(udharPaidInput) || 0)
                            )
                          )} Udhar`
                        : `Confirm · ₹${formatPrice(
                            Math.max(
                              0,
                              (Number(liveBill.total) || 0) - (Number(udharPaidInput) || 0)
                            )
                          )}`}
                  </span>
                </motion.button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Fallback Print-Only DOM Node for environments that invoke window.print() directly */}
      <div className="hidden print-only text-black bg-white p-4 font-sans w-full max-w-[300px] mx-auto text-sm">
        <div className="text-center border-b-2 border-black pb-2 mb-3">
          <div className="font-black text-2xl tracking-tight">SmartRooti</div>
          <div className="text-[10px] font-semibold text-slate-700 mt-0.5 leading-snug">
            Shingh Dorjar Mor, Krishnanagar, West Bengal 741101
          </div>
          <div className="inline-block border border-black rounded-full px-2 py-0.5 text-[9px] font-bold uppercase tracking-widest mt-1">
            Official Sales Receipt
          </div>
          <div className="text-[9.5px] font-bold font-mono mt-1">
            FSSAI Lic. No.: 22825119000308
          </div>
        </div>

        <div className="text-xs mb-3 border border-black rounded p-2 space-y-0.5">
          <div className="flex justify-between font-bold border-b border-dashed border-black pb-1 mb-1">
            <span>#{shortId}</span>
            <span>{livePaymentStatus.badgeLabel}</span>
          </div>
          <div className="flex justify-between">
            <span>Date:</span>
            <span className="font-mono">{formatDateToDMY(liveBill.date)}</span>
          </div>
          {liveBill.customerName && (
            <div className="flex justify-between">
              <span>Customer:</span>
              <span className="font-bold">{liveBill.customerName}</span>
            </div>
          )}
        </div>

        <div className="mb-3">
          <div className="flex font-bold text-[10px] uppercase border-y border-black py-1 mb-1.5">
            <div className="flex-1">Item Details</div>
            <div className="w-10 text-center">Qty</div>
            <div className="w-16 text-right">Amount</div>
          </div>
          {(liveBill.items || []).map((item, idx) => (
            <div key={idx} className="flex text-xs py-1 border-b border-dotted border-slate-400">
              <div className="flex-1 pr-1 truncate font-semibold">{item.name}</div>
              <div className="w-10 text-center font-mono">{item.quantity}</div>
              <div className="w-16 text-right font-mono font-bold">
                ₹{formatPrice((Number(item.quantity) || 0) * (Number(item.price) || 0))}
              </div>
            </div>
          ))}
        </div>

        {livePaymentStatus.isPartialUdhar && (
          <div className="border-t border-dashed border-black pt-1.5 mb-2 text-xs space-y-0.5">
            <div className="flex justify-between font-bold">
              <span>Bill Total:</span>
              <span className="font-mono">₹{formatPrice(Number(liveBill.total) || 0)}</span>
            </div>
            <div className="flex justify-between font-bold">
              <span>Paid Now:</span>
              <span className="font-mono">₹{formatPrice(livePaymentStatus.paidAmount)}</span>
            </div>
          </div>
        )}

        <div className="flex justify-between items-center font-black border-2 border-black rounded px-2.5 py-2 text-sm">
          <span>{livePaymentStatus.escPosTotalLabel}</span>
          <span className="font-mono text-base">
            ₹{formatPrice(livePaymentStatus.isUdhar ? livePaymentStatus.udharAmount : Number(liveBill.total) || 0)}
          </span>
        </div>

        <div className="text-center text-[11px] font-bold mt-4 pb-4">
          Thank you for shopping with SmartRooti!
        </div>
      </div>
    </div>
  );
}
