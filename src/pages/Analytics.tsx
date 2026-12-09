import React, { useMemo, useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence, useDragControls } from 'motion/react';
import {
  formatPrice,
  useOptimizedTransition,
  useHardwareAcceleration,
  getAppBusinessDate,
  getAppBusinessIsoDate,
  isPerformanceModeEnabled,
} from '../lib/utils';
import {
  ArrowLeft,
  Sparkles,
  ShoppingBag,
  Flame,
  AlertTriangle,
  Copy,
  Check,
  Zap,
  Send,
  RefreshCw,
  ArrowUpRight,
  RotateCcw,
  BarChart3,
  Clock,
  FileText,
  Printer,
  Tag,
  X,
  Users,
} from 'lucide-react';
import { useGlobalBills } from '../lib/BillsContext';
import { useGlobalProducts } from '../lib/ProductsContext';
import { useAuth } from '../lib/AuthContext';
import { useNavigate, Navigate } from 'react-router-dom';
import { AreaChart, Area, BarChart, Bar, XAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts';
import { triggerHaptic } from '../lib/haptics';
import { db } from '../lib/firebase';
import { collection, doc, onSnapshot } from 'firebase/firestore';
import { askGeminiAssistantStream, StoreContext } from '../lib/geminiApi';
import { getImageUrl } from '../lib/imageUtils';
import { ProductImagePlaceholder } from '../components/ProductImagePlaceholder';
import { getEffectiveProductCost } from '../lib/firestoreHooks';
import {
  sendEscPosZReportToConnectedPrinter,
  getPrinterState,
  subscribePrinterState,
  connectRealPrinter,
  PrinterState,
} from '../lib/printerManager';
import { triggerIsolatedZReportPrint } from '../components/analytics/zReportPrintEngine';
import {
  getDefaultZReportPreset,
  resolve30DayChartAnchorDate,
  shouldTriggerSheetUpwardDragShake,
  SHEET_HANDLE_SHAKE_KEYFRAMES,
} from '../lib/adminAccountUtils';
import { getBillUdharBreakdown } from '../lib/receiptHelpers';

type TimeframeTab = '30days' | 'year';
type AiFeatureTab = 'buy_next' | 'velocity' | 'patterns' | 'advisor';

const Z_REPORT_BACKDROP_TRANSITION = {
  duration: 0.2,
  ease: [0.22, 1, 0.36, 1] as const,
};

const Z_REPORT_SHEET_VARIANTS = {
  hidden: {
    y: '100%',
    opacity: 0.85,
  },
  visible: {
    y: 0,
    opacity: 1,
    transition: {
      type: 'spring' as const,
      stiffness: 400,
      damping: 35,
      mass: 0.78,
    },
  },
  exit: {
    y: '104%',
    opacity: 0,
    transition: {
      duration: 0.19,
      ease: [0.32, 0, 0.67, 0] as const,
    },
  },
};

export function Analytics() {
  const { isAdmin: isUserAdmin, isRealAdmin } = useAuth();
  const isAdmin = isRealAdmin || isUserAdmin || sessionStorage.getItem('adminAuth') === 'true';
  const { bills } = useGlobalBills();
  const { products } = useGlobalProducts();
  const navigate = useNavigate();
  const chartContainerRef = useRef<HTMLDivElement | null>(null);
  const [chartReadyWidth, setChartReadyWidth] = useState<number>(0);

  useEffect(() => {
    if (isRealAdmin || isUserAdmin) {
      sessionStorage.setItem('adminAuth', 'true');
    }
  }, [isRealAdmin, isUserAdmin]);

  const [activeTab, setActiveTab] = useState<TimeframeTab>('30days');
  const [aiTab, setAiTab] = useState<AiFeatureTab>('buy_next');
  const [otherCostsList, setOtherCostsList] = useState<any[]>(() => {
    try {
      const cached = localStorage.getItem('local_other_costs_fallback');
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {}
    return [];
  });
  const otherCostsAmount = useMemo(() => {
    const today = getAppBusinessDate();
    today.setHours(0, 0, 0, 0);
    const chartEndDay = resolve30DayChartAnchorDate(bills, today);
    const windowStart =
      activeTab === '30days'
        ? new Date(
            chartEndDay.getFullYear(),
            chartEndDay.getMonth(),
            chartEndDay.getDate() - 29,
            0,
            0,
            0,
            0
          ).getTime()
        : new Date(today.getFullYear(), today.getMonth() - 11, 1).getTime();
    const windowEnd =
      activeTab === '30days'
        ? new Date(
            chartEndDay.getFullYear(),
            chartEndDay.getMonth(),
            chartEndDay.getDate(),
            23,
            59,
            59,
            999
          ).getTime()
        : Infinity;
    return otherCostsList.reduce((acc, c) => {
      if (!c) return acc;
      if (c.linkedBillId || String(c.id || '').startsWith('udhaar_bill_')) return acc;
      const ts = new Date(c.date).getTime();
      if (!Number.isNaN(ts) && (ts < windowStart || ts > windowEnd)) return acc;
      const amt = Number(c.amount);
      return acc + (Number.isFinite(amt) && amt > 0 ? amt : 0);
    }, 0);
  }, [otherCostsList, activeTab, bills]);
  const [copiedShoppingList, setCopiedShoppingList] = useState(false);
  const [copiedAiAdvice, setCopiedAiAdvice] = useState(false);

  // End-of-Day Shift Closing Summary (Z-Report) State (12:00 AM business day cutoff)
  const [isZReportOpen, setIsZReportOpen] = useState(false);
  const [zReportDatePreset, setZReportDatePreset] = useState<'today' | 'yesterday' | 'custom'>(() =>
    getDefaultZReportPreset(bills, getAppBusinessDate())
  );
  const [zReportCustomDate, setZReportCustomDate] = useState<string>(() => getAppBusinessIsoDate());
  const [zReportSectionTab, setZReportSectionTab] = useState<'items' | 'cashiers' | 'outlays'>('items');
  const [showAllZItems, setShowAllZItems] = useState(false);
  const [copiedZReport, setCopiedZReport] = useState(false);
  const [printingZReport, setPrintingZReport] = useState(false);
  const [zReportPrinterAlert, setZReportPrinterAlert] = useState(false);
  const [printerState, setPrinterState] = useState<PrinterState>(() => getPrinterState());
  const zReportDragControls = useDragControls();
  const [zReportHandleShake, setZReportHandleShake] = useState(false);
  const [perfMode, setPerfMode] = useState(() => isPerformanceModeEnabled());

  useEffect(() => {
    const syncPerf = () => setPerfMode(isPerformanceModeEnabled());
    window.addEventListener('performanceModeChanged', syncPerf);
    return () => window.removeEventListener('performanceModeChanged', syncPerf);
  }, []);

  useEffect(() => {
    setShowAllZItems(false);
  }, [isZReportOpen, zReportDatePreset, zReportCustomDate]);

  useEffect(() => {
    if (!isZReportOpen) return;
    const handleAndroidBack = (e: Event) => {
      e.preventDefault();
      setIsZReportOpen(false);
    };
    window.addEventListener('androidBackPress', handleAndroidBack);
    return () => window.removeEventListener('androidBackPress', handleAndroidBack);
  }, [isZReportOpen]);

  useEffect(() => {
    return subscribePrinterState((state) => {
      setPrinterState(state);
      if (state.connected) {
        setZReportPrinterAlert(false);
      }
    });
  }, []);
  const [savedZReportsList, setSavedZReportsList] = useState<any[]>(() => {
    try {
      const cached = localStorage.getItem('local_z_reports_fallback');
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {}
    return [];
  });

  // Live Gemini AI Advisor State
  const [aiPrompt, setAiPrompt] = useState('');
  const [aiResponse, setAiResponse] = useState('');
  const [aiLoading, setAiLoading] = useState(false);
  const [activePromptLabel, setActivePromptLabel] = useState('');

  const timeframeTrackRef = useRef<HTMLDivElement | null>(null);
  const aiTrackRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = chartContainerRef.current;
    if (!el) return;

    const updateDimensions = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setChartReadyWidth((prev) => {
          const next = Math.floor(rect.width);
          return prev === next ? prev : next;
        });
      }
    };

    updateDimensions();
    const rafId = requestAnimationFrame(updateDimensions);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const width = entry.contentRect.width;
          if (width > 0) {
            setChartReadyWidth((prev) => {
              const next = Math.floor(width);
              return prev === next ? prev : next;
            });
          }
        }
      });
      observer.observe(el);
    } else {
      window.addEventListener('resize', updateDimensions);
    }

    return () => {
      cancelAnimationFrame(rafId);
      if (observer) {
        observer.disconnect();
      } else {
        window.removeEventListener('resize', updateDimensions);
      }
    };
  }, [isAdmin]);

  useEffect(() => {
    if (!isAdmin) return;
    const unsubscribe = onSnapshot(
      collection(db, 'other_costs'),
      (snapshot) => {
        if (snapshot.empty && snapshot.metadata.fromCache) {
          try {
            const cached = localStorage.getItem('local_other_costs_fallback');
            if (cached) {
              const parsed = JSON.parse(cached);
              if (Array.isArray(parsed) && parsed.length > 0) {
                setOtherCostsList(parsed);
                return;
              }
            }
          } catch {}
        }
        const list: any[] = [];
        snapshot.forEach((docSnap) => {
          const data = docSnap.data();
          list.push({ id: docSnap.id, ...data });
        });
        setOtherCostsList(list);
        try {
          localStorage.setItem('local_other_costs_fallback', JSON.stringify(list));
        } catch {}
      },
      (err) => {
        console.warn('Analytics cost reading failed', err);
      }
    );

    const unsubZReports = onSnapshot(
      doc(db, 'settings', 'z_reports_snapshot'),
      (snap) => {
        if (!snap.exists()) return;
        const data = snap.data();
        if (Array.isArray(data?.reports) && data.reports.length > 0) {
          setSavedZReportsList(data.reports);
          try {
            localStorage.setItem('local_z_reports_fallback', JSON.stringify(data.reports));
          } catch {}
        }
      },
      () => {}
    );

    const handleLocalUpdate = (e: Event) => {
      const custom = e as CustomEvent<any[]>;
      if (Array.isArray(custom.detail)) {
        setOtherCostsList(custom.detail);
      }
    };

    const handleZReportsUpdate = (e: Event) => {
      const custom = e as CustomEvent<any[]>;
      if (Array.isArray(custom.detail)) {
        setSavedZReportsList(custom.detail);
      }
    };

    window.addEventListener('otherCostsUpdated', handleLocalUpdate);
    window.addEventListener('localOtherCostsUpdated', handleLocalUpdate);
    window.addEventListener('zReportsUpdated', handleZReportsUpdate);
    return () => {
      unsubscribe();
      unsubZReports();
      window.removeEventListener('otherCostsUpdated', handleLocalUpdate);
      window.removeEventListener('localOtherCostsUpdated', handleLocalUpdate);
      window.removeEventListener('zReportsUpdated', handleZReportsUpdate);
    };
  }, [isAdmin]);

  // Fast product lookup maps for cost resolution across historical bills
  const productLookup = useMemo(() => {
    const byId = new Map<string, any>();
    const byName = new Map<string, any>();
    products.forEach((p) => {
      if (p.id) byId.set(String(p.id).toLowerCase().trim(), p);
      if (p.name) byName.set(String(p.name).toLowerCase().trim(), p);
    });
    return { byId, byName };
  }, [products]);

  const resolveItemUnitCost = (item: any, billTimestamp: number): number => {
    if (
      item?.costPrice !== undefined &&
      item?.costPrice !== null &&
      !Number.isNaN(Number(item.costPrice)) &&
      Number(item.costPrice) > 0
    ) {
      return Math.max(0, Number(item.costPrice));
    }
    const idKey = String(item?.productId || '').toLowerCase().trim();
    const nameKey = String(item?.name || '').toLowerCase().trim();
    const matchedProd = productLookup.byId.get(idKey) || productLookup.byName.get(nameKey);
    if (!matchedProd) {
      return getEffectiveProductCost({ id: item?.productId, name: item?.name }, billTimestamp);
    }
    return getEffectiveProductCost(matchedProd, billTimestamp);
  };

  const computeBillCostAndProfit = (bill: any, billTs: number) => {
    const billDiscount = Math.max(0, Number(bill?.discount) || 0);
    const items = Array.isArray(bill?.items) ? bill.items : [];
    let billCogs = 0;
    let billProfit = 0;
    let hasAnyPricedItem = false;
    items.forEach((item: any) => {
      const qty = Math.max(0, Number(item.quantity) || 0);
      if (qty <= 0) return;
      const sellPrice = Math.max(0, Number(item.price) || 0);
      const unitCost = resolveItemUnitCost(item, billTs);
      if (unitCost > 0) {
        hasAnyPricedItem = true;
        billCogs += unitCost * qty;
        billProfit += (sellPrice - unitCost) * qty;
      }
    });
    if (billDiscount > 0 && hasAnyPricedItem) {
      billProfit -= billDiscount;
    }
    return { billCogs, billProfit };
  };

  const { chartData, totalAmount, totalCogs, grossProductProfit } = useMemo(() => {
    type ChartPoint = { name: string; total: number; profit: number; timestamp?: number; month?: number; year?: number };
    const getBillCollectedShare = (bill: any): { collectedAmount: number; ratio: number } => {
      if (bill.status === 'on_hold' || bill.status === 'cancelled') {
        if (!bill.isUdhar && bill.status !== 'on_udhar') {
          return { collectedAmount: 0, ratio: 0 };
        }
      }
      const breakdown = getBillUdharBreakdown(bill);
      if (breakdown.isUdhar) {
        if (breakdown.isPartialUdhar && breakdown.billTotal > 0) {
          return {
            collectedAmount: breakdown.paidAmount,
            ratio: breakdown.paidAmount / breakdown.billTotal,
          };
        }
        return { collectedAmount: 0, ratio: 0 };
      }
      const billTot = Number(bill.total) || 0;
      return { collectedAmount: billTot, ratio: billTot > 0 ? 1 : 0 };
    };

    if (activeTab === '30days') {
      const data: ChartPoint[] = [];
      // Match Z-Report default date rule: show up to today if at least 1 bill exists today,
      // otherwise show the 30-day window ending at yesterday.
      const anchorDay = resolve30DayChartAnchorDate(bills, getAppBusinessDate());

      for (let i = 29; i >= 0; i--) {
        const d = new Date(anchorDay);
        d.setDate(d.getDate() - i);
        data.push({
          name: d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
          timestamp: d.getTime(),
          total: 0,
          profit: 0,
        });
      }

      let cogsSum = 0;
      let profitSum = 0;
      bills.forEach((bill) => {
        const { collectedAmount, ratio } = getBillCollectedShare(bill);
        if (collectedAmount <= 0 || ratio <= 0) return;
        const billTs = new Date(bill.date).getTime();
        if (Number.isNaN(billTs)) return;
        // Bills use 12:00 AM midnight cutoff because billing stops around 11:30 PM
        const billDate = new Date(billTs);
        billDate.setHours(0, 0, 0, 0);

        const point = data.find((d) => d.timestamp === billDate.getTime());
        if (point) {
          point.total += collectedAmount;
          const { billCogs, billProfit } = computeBillCostAndProfit(bill, billTs);
          const scaledCogs = Math.round(billCogs * ratio * 100) / 100;
          const scaledProfit = Math.round(billProfit * ratio * 100) / 100;
          cogsSum += scaledCogs;
          profitSum += scaledProfit;
          point.profit += scaledProfit;
        }
      });

      const grossSales = data.reduce((sum, d) => sum + d.total, 0);
      return {
        chartData: data,
        totalAmount: grossSales,
        totalCogs: cogsSum,
        grossProductProfit: profitSum,
      };
    } else {
      const data: ChartPoint[] = [];
      const today = getAppBusinessDate();

      for (let i = 11; i >= 0; i--) {
        const d = new Date(today.getFullYear(), today.getMonth() - i, 1);
        data.push({
          name: d.toLocaleDateString(undefined, { month: 'short' }),
          month: d.getMonth(),
          year: d.getFullYear(),
          total: 0,
          profit: 0,
        });
      }

      let cogsSum = 0;
      let profitSum = 0;
      bills.forEach((bill) => {
        const { collectedAmount, ratio } = getBillCollectedShare(bill);
        if (collectedAmount <= 0 || ratio <= 0) return;
        const billTs = new Date(bill.date).getTime();
        if (Number.isNaN(billTs)) return;
        const billDate = new Date(billTs);
        const point = data.find(
          (d) => d.month === billDate.getMonth() && d.year === billDate.getFullYear()
        );
        if (point) {
          point.total += collectedAmount;
          const { billCogs, billProfit } = computeBillCostAndProfit(bill, billTs);
          const scaledCogs = Math.round(billCogs * ratio * 100) / 100;
          const scaledProfit = Math.round(billProfit * ratio * 100) / 100;
          cogsSum += scaledCogs;
          profitSum += scaledProfit;
          point.profit += scaledProfit;
        }
      });

      const grossSales = data.reduce((sum, d) => sum + d.total, 0);
      return {
        chartData: data,
        totalAmount: grossSales,
        totalCogs: cogsSum,
        grossProductProfit: profitSum,
      };
    }
  }, [bills, activeTab, productLookup]);

  // Catalog Cost Configuration Stats (Only shown in Analytics)
  const costConfigSummary = useMemo(() => {
    let configuredCount = 0;
    products.forEach((p) => {
      const activeCost = getEffectiveProductCost(p);
      if (activeCost > 0) configuredCount += 1;
    });
    return {
      configuredCount,
      totalProducts: products.length,
    };
  }, [products]);

  // ============================================================================
  // END-OF-DAY SHIFT CLOSING SUMMARY (Z-REPORT) ENGINE
  // - App-wide "Today" closes at 12:00 AM midnight (before 12:00 AM = today, >= 12:00 AM = next day).
  // - Both bills and shift expenses/outlays use the 12:00 AM midnight cutoff.
  // ============================================================================
  const zReportData = useMemo(() => {
    const todayBiz = getAppBusinessDate();
    const targetDay = new Date(todayBiz);
    if (zReportDatePreset === 'yesterday') {
      targetDay.setDate(targetDay.getDate() - 1);
    } else if (zReportDatePreset === 'custom' && zReportCustomDate) {
      const [y, m, d] = zReportCustomDate.split('-').map(Number);
      if (y && m && d) {
        targetDay.setFullYear(y, m - 1, d);
      }
    }
    if (targetDay.getTime() > todayBiz.getTime()) {
      targetDay.setTime(todayBiz.getTime());
    }

    // Bills window: 12:00 AM midnight to 11:59:59.999 PM (billing stops ~11:30 PM)
    const billDayStart = new Date(
      targetDay.getFullYear(),
      targetDay.getMonth(),
      targetDay.getDate(),
      0,
      0,
      0,
      0
    ).getTime();
    const billDayEnd = new Date(
      targetDay.getFullYear(),
      targetDay.getMonth(),
      targetDay.getDate(),
      23,
      59,
      59,
      999
    ).getTime();

    // App/Shift window for expenses: 12:00 AM midnight cutoff
    const targetIsoDate = `${targetDay.getFullYear()}-${String(targetDay.getMonth() + 1).padStart(2, '0')}-${String(targetDay.getDate()).padStart(2, '0')}`;

    const dateLabel = targetDay.toLocaleDateString(undefined, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });

    const completedBills: any[] = [];
    const heldBills: any[] = [];
    const udharBills: any[] = [];

    bills.forEach((b) => {
      if ((b as any).status === 'cancelled') return;
      const ts = new Date(b.date).getTime();
      if (Number.isNaN(ts)) return;
      if (ts >= billDayStart && ts <= billDayEnd) {
        const breakdown = getBillUdharBreakdown(b);
        if (breakdown.isUdhar) {
          udharBills.push(b);
          if (breakdown.isPartialUdhar) {
            completedBills.push(b);
          }
        } else if (b.status === 'on_hold') {
          heldBills.push(b);
        } else {
          completedBills.push(b);
        }
      }
    });

    let grossSales = 0;
    let itemsSubtotalSum = 0;
    let totalDiscount = 0;
    let totalUnitsSold = 0;
    let shiftCogs = 0;
    let grossProductProfitDay = 0;
    let firstBillTs: number | null = null;
    let lastBillTs: number | null = null;

    const cashierMap: Record<string, { name: string; bills: number; sales: number; profit: number }> = {};
    const itemSoldMap: Record<
      string,
      {
        name: string;
        qty: number;
        pricedQty: number;
        unitSellPrice: number;
        unitBuyCost: number;
        revenue: number;
        cogs: number;
        profit: number;
      }
    > = {};

    completedBills.forEach((bill) => {
      const ts = new Date(bill.date).getTime();
      if (firstBillTs === null || ts < firstBillTs) firstBillTs = ts;
      if (lastBillTs === null || ts > lastBillTs) lastBillTs = ts;

      const breakdown = getBillUdharBreakdown(bill);
      const rawBillTotal = Number(bill.total) || 0;
      const collectedTotal = breakdown.isPartialUdhar ? breakdown.paidAmount : rawBillTotal;
      const paidRatio =
        breakdown.isPartialUdhar && rawBillTotal > 0
          ? breakdown.paidAmount / rawBillTotal
          : 1;
      const billDiscount = Math.max(0, Number(bill.discount) || 0) * paidRatio;
      grossSales += collectedTotal;
      totalDiscount += billDiscount;

      const cashierName = String(bill.userName || bill.billerName || 'Store Counter').trim() || 'Store Counter';
      if (!cashierMap[cashierName]) {
        cashierMap[cashierName] = { name: cashierName, bills: 0, sales: 0, profit: 0 };
      }
      cashierMap[cashierName].bills += 1;
      cashierMap[cashierName].sales += collectedTotal;

      let billCogs = 0;
      let billProfit = 0;
      let hasAnyPricedItem = false;
      const items = Array.isArray(bill.items) ? bill.items : [];
      items.forEach((item: any) => {
        const qty = Math.max(0, Number(item.quantity) || 0);
        if (qty <= 0) return;
        const sellPrice = Math.max(0, Number(item.price) || 0);
        const unitCost = resolveItemUnitCost(item, ts);
        const hasBuyPrice = unitCost > 0;
        const itemRev = sellPrice * qty * paidRatio;
        // If buy price is NOT set (unitCost <= 0), itemCogs = 0 and itemProfit = 0 (not added to profit)
        const itemCogs = hasBuyPrice ? unitCost * qty * paidRatio : 0;
        const itemProfit = hasBuyPrice ? itemRev - itemCogs : 0;
        if (hasBuyPrice) hasAnyPricedItem = true;

        itemsSubtotalSum += itemRev;
        totalUnitsSold += qty;
        billCogs += itemCogs;
        billProfit += itemProfit;
        shiftCogs += itemCogs;

        const key = String(item.productId || item.name || 'item').toLowerCase().trim();
        if (!itemSoldMap[key]) {
          itemSoldMap[key] = {
            name: item.name || 'Item',
            qty: 0,
            pricedQty: 0,
            unitSellPrice: sellPrice,
            unitBuyCost: hasBuyPrice ? unitCost : 0,
            revenue: 0,
            cogs: 0,
            profit: 0,
          };
        }
        itemSoldMap[key].qty += qty;
        if (hasBuyPrice) {
          itemSoldMap[key].pricedQty += qty * paidRatio;
        }
        itemSoldMap[key].revenue += itemRev;
        itemSoldMap[key].cogs += itemCogs;
        itemSoldMap[key].profit += itemProfit;
        itemSoldMap[key].unitBuyCost =
          itemSoldMap[key].pricedQty > 0
            ? Math.round((itemSoldMap[key].cogs / itemSoldMap[key].pricedQty) * 100) / 100
            : 0;
      });

      if (billDiscount > 0 && hasAnyPricedItem) {
        billProfit -= billDiscount;
      }
      grossProductProfitDay += billProfit;
      cashierMap[cashierName].profit += billProfit;
    });

    let dayOtherCosts = 0;
    const dayOutlayItems: { id: string; title: string; category: string; amount: number; time: string }[] = [];
    otherCostsList.forEach((c) => {
      if (c.linkedBillId || String(c.id || '').startsWith('udhaar_bill_')) return;
      const rawDate = c.createdAt || c.date || c.timestamp;
      if (rawDate) {
        const ts = typeof rawDate === 'number' ? rawDate : new Date(rawDate).getTime();
        // Use 12:00 AM midnight business day cutoff for expenses/outlays
        if (!isNaN(ts) && getAppBusinessIsoDate(ts) === targetIsoDate) {
          const amt = Number(c.amount) || 0;
          dayOtherCosts += amt;
          dayOutlayItems.push({
            id: String(c.id || Math.random()),
            title: String(c.title || c.name || 'Shop Expense'),
            category: String(c.category || 'expense'),
            amount: amt,
            time: new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          });
        }
      }
    });

    const netShiftProfit = grossProductProfitDay - dayOtherCosts;
    const expectedCashInDrawer = Math.max(0, grossSales - dayOtherCosts);
    const grossMarginPctDay =
      grossSales > 0 ? Math.round((grossProductProfitDay / grossSales) * 100) : 0;
    const avgBillValue =
      completedBills.length > 0 ? Math.round(grossSales / completedBills.length) : 0;
    const heldBillsTotal = heldBills.reduce((s, b) => s + (Number(b.total) || 0), 0);
    const udharBillsTotal = udharBills.reduce(
      (s, b) => s + getBillUdharBreakdown(b).udharAmount,
      0
    );

    const cashiers = Object.values(cashierMap).sort((a, b) => b.sales - a.sales);
    const soldItems = Object.values(itemSoldMap).sort((a, b) => b.revenue - a.revenue);
    const maxSoldItemRev = Math.max(1, ...soldItems.map((it) => it.revenue));

    // Fallback to restored Z-Report snapshot if no live bills or expenses are loaded for this date
    const hasLiveActivity =
      completedBills.length > 0 ||
      heldBills.length > 0 ||
      udharBills.length > 0 ||
      dayOutlayItems.length > 0;

    if (!hasLiveActivity && Array.isArray(savedZReportsList) && savedZReportsList.length > 0) {
      const savedEntry = savedZReportsList.find(
        (r: any) => String(r?.date || r?.targetIsoDate || '') === targetIsoDate
      );
      if (savedEntry) {
        const sGross = Number(savedEntry.grossSales) || 0;
        const sDiscount = Number(savedEntry.totalDiscount) || 0;
        const sCogs = Number(savedEntry.shiftCogs) || 0;
        const sOther = Number(savedEntry.dayOtherCosts) || 0;
        const sGrossProfit =
          savedEntry.grossProductProfitDay !== undefined
            ? Number(savedEntry.grossProductProfitDay)
            : sGross - sCogs;
        const sNetProfit =
          savedEntry.netShiftProfit !== undefined
            ? Number(savedEntry.netShiftProfit)
            : sGrossProfit - sOther;
        const sCash =
          savedEntry.expectedCashInDrawer !== undefined
            ? Number(savedEntry.expectedCashInDrawer)
            : Math.max(0, sGross - sOther);
        const sCompleted = Number(savedEntry.completedBillsCount) || 0;
        const sSoldItems = Array.isArray(savedEntry.soldItems) ? savedEntry.soldItems : [];
        return {
          dateLabel,
          targetIsoDate,
          completedBillsCount: sCompleted,
          heldBillsCount: 0,
          heldBillsTotal: 0,
          udharBillsCount: 0,
          udharBillsTotal: 0,
          grossSales: sGross,
          itemsSubtotalSum:
            Number(savedEntry.itemsSubtotalSum) > 0
              ? Number(savedEntry.itemsSubtotalSum)
              : sGross + sDiscount,
          avgBillValue:
            savedEntry.avgBillValue !== undefined
              ? Number(savedEntry.avgBillValue)
              : sCompleted > 0
              ? Math.round(sGross / sCompleted)
              : 0,
          totalDiscount: sDiscount,
          totalUnitsSold: Number(savedEntry.totalUnitsSold) || 0,
          shiftCogs: sCogs,
          grossProductProfitDay: sGrossProfit,
          grossMarginPctDay:
            savedEntry.grossMarginPctDay !== undefined
              ? Number(savedEntry.grossMarginPctDay)
              : sGross > 0
              ? Math.round((sGrossProfit / sGross) * 100)
              : 0,
          dayOtherCosts: sOther,
          dayOutlayItems: Array.isArray(savedEntry.dayOutlayItems) ? savedEntry.dayOutlayItems : [],
          netShiftProfit: sNetProfit,
          expectedCashInDrawer: sCash,
          firstBillTime: String(savedEntry.firstBillTime || '—'),
          lastBillTime: String(savedEntry.lastBillTime || '—'),
          cashiers: Array.isArray(savedEntry.cashiers) ? savedEntry.cashiers : [],
          soldItems: sSoldItems,
          maxSoldItemRev: Math.max(1, ...sSoldItems.map((it: any) => Number(it?.revenue) || 0)),
        };
      }
    }

    return {
      dateLabel,
      targetIsoDate,
      completedBillsCount: completedBills.length,
      heldBillsCount: heldBills.length,
      heldBillsTotal,
      udharBillsCount: udharBills.length,
      udharBillsTotal,
      grossSales,
      itemsSubtotalSum,
      avgBillValue,
      totalDiscount,
      totalUnitsSold,
      shiftCogs,
      grossProductProfitDay,
      grossMarginPctDay,
      dayOtherCosts,
      dayOutlayItems,
      netShiftProfit,
      expectedCashInDrawer,
      firstBillTime: firstBillTs
        ? new Date(firstBillTs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        : '—',
      lastBillTime: lastBillTs
        ? new Date(lastBillTs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        : '—',
      cashiers,
      soldItems,
      maxSoldItemRev,
    };
  }, [bills, zReportDatePreset, zReportCustomDate, otherCostsList, productLookup, savedZReportsList]);

  const stepZReportDate = (deltaDays: number) => {
    triggerHaptic('selection');
    const [y, m, d] = zReportData.targetIsoDate.split('-').map(Number);
    const base = new Date(y, (m || 1) - 1, d || 1);
    base.setDate(base.getDate() + deltaDays);
    const nowBiz = getAppBusinessDate();
    const todayZero = new Date(nowBiz.getFullYear(), nowBiz.getMonth(), nowBiz.getDate()).getTime();
    const yestZero = new Date(nowBiz.getFullYear(), nowBiz.getMonth(), nowBiz.getDate() - 1).getTime();
    const nextZero = new Date(base.getFullYear(), base.getMonth(), base.getDate()).getTime();
    if (nextZero > todayZero) return;

    const nextIso = `${base.getFullYear()}-${String(base.getMonth() + 1).padStart(2, '0')}-${String(base.getDate()).padStart(2, '0')}`;
    setZReportCustomDate(nextIso);
    if (nextZero === todayZero) {
      setZReportDatePreset('today');
    } else if (nextZero === yestZero) {
      setZReportDatePreset('yesterday');
    } else {
      setZReportDatePreset('custom');
    }
  };

  const formatSignedMoney = (val: number, showPlus = false): string => {
    const num = Number(val) || 0;
    if (num < 0) return `-₹${formatPrice(Math.abs(num))}`;
    if (num > 0 && showPlus) return `+₹${formatPrice(num)}`;
    return `₹${formatPrice(num)}`;
  };

  const handleCopyZReport = () => {
    triggerHaptic('selection');
    const lines = [
      `📊 SmartRooti · DAILY Z-REPORT (${zReportData.dateLabel})`,
      `Hours: ${zReportData.completedBillsCount > 0 ? `${zReportData.firstBillTime} – ${zReportData.lastBillTime}` : 'No sales'}`,
      `----------------------------------------`,
      `Total Sales:      ₹${formatPrice(zReportData.grossSales)} (${zReportData.completedBillsCount} bills, ${zReportData.totalUnitsSold} items)`,
      zReportData.totalDiscount > 0
        ? `Discounts:       -₹${formatPrice(zReportData.totalDiscount)}`
        : null,
      `Item Buy Cost:   -₹${formatPrice(zReportData.shiftCogs)}`,
      zReportData.dayOtherCosts > 0
        ? `Shop Expenses:   -₹${formatPrice(zReportData.dayOtherCosts)}`
        : null,
      `${zReportData.netShiftProfit >= 0 ? 'Final Profit:    ' : 'Net Loss:        '} ${formatSignedMoney(zReportData.netShiftProfit, true)}`,
      `Cash in Drawer:   ₹${formatPrice(zReportData.expectedCashInDrawer)}`,
      zReportData.udharBillsCount > 0
        ? `Pending Udhar:    ₹${formatPrice(zReportData.udharBillsTotal)} (${zReportData.udharBillsCount} bills)`
        : null,
      zReportData.heldBillsCount > 0
        ? `Bills on Hold:    ₹${formatPrice(zReportData.heldBillsTotal)} (${zReportData.heldBillsCount} bills)`
        : null,
      zReportData.soldItems.length > 0 ? `----------------------------------------` : null,
      zReportData.soldItems.length > 0 ? `TOP ITEMS SOLD:` : null,
      ...zReportData.soldItems.slice(0, 12).map(
        (it) =>
          `• ${it.name} (${it.qty}x) — ₹${formatPrice(it.revenue)} (${formatSignedMoney(it.profit, true)})`
      ),
    ].filter(Boolean);

    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(lines.join('\n')).catch(() => {});
    }
    setCopiedZReport(true);
    setTimeout(() => setCopiedZReport(false), 2400);
  };

  const handlePrintZReport = async () => {
    if (printingZReport) return;
    const livePrinter = getPrinterState();
    const hasAndroidPrint = typeof (window as any).AndroidExporter?.printHtml === 'function';
    if (!livePrinter.connected && !hasAndroidPrint) {
      triggerHaptic('error');
      setPrintingZReport(false);
      setZReportPrinterAlert(true);
      return;
    }
    setZReportPrinterAlert(false);
    triggerHaptic('heavy');
    setPrintingZReport(true);
    try {
      const sentDirect = livePrinter.connected
        ? await sendEscPosZReportToConnectedPrinter(zReportData)
        : false;
      if (!sentDirect) {
        triggerIsolatedZReportPrint(zReportData);
      }
      triggerHaptic('success');
    } catch {
      triggerHaptic('error');
    } finally {
      setTimeout(() => setPrintingZReport(false), 1000);
    }
  };

  // ============================================================================
  // AI STORE INTELLIGENCE ENGINE (100% Grounded in Existing Catalog & Real Bills)
  // ============================================================================
  const aiInsights = useMemo(() => {
    const now = Date.now();
    const sevenDaysAgo = now - 7 * 86400000;
    const thirtyDaysAgo = now - 30 * 86400000;

    // Lookup set of existing catalog products so we never recommend non-existent items
    const catalogById = new Map<string, any>();
    const catalogByName = new Map<string, any>();
    products.forEach((p) => {
      if (p.id) catalogById.set(String(p.id).toLowerCase().trim(), p);
      if (p.name) catalogByName.set(String(p.name).toLowerCase().trim(), p);
    });

    const sold7dById: Record<string, number> = {};
    const sold30dById: Record<string, number> = {};
    const rev30dById: Record<string, number> = {};
    const cogs30dById: Record<string, number> = {};
    const profit30dById: Record<string, number> = {};
    const pairMap: Record<
      string,
      { aName: string; bName: string; aPrice: number; bPrice: number; count: number }
    > = {};
    const dayOfWeekTotals = [0, 0, 0, 0, 0, 0, 0];
    const dayOfWeekCounts = [0, 0, 0, 0, 0, 0, 0];

    // Time-of-day shift buckets: Morning (6-12), Afternoon (12-17), Evening (17-21), Night (21-6)
    const timeBuckets = [
      { id: 'morning', label: 'Morning', range: '6 AM – 12 PM', revenue: 0, bills: 0 },
      { id: 'afternoon', label: 'Afternoon', range: '12 PM – 5 PM', revenue: 0, bills: 0 },
      { id: 'evening', label: 'Evening', range: '5 PM – 9 PM', revenue: 0, bills: 0 },
      { id: 'night', label: 'Late / Night', range: '9 PM – 6 AM', revenue: 0, bills: 0 },
    ];

    let revenueLast7d = 0;
    let revenuePrev7d = 0;
    let billsLast7d = 0;

    bills.forEach((bill) => {
      const st = String(bill.status || '');
      if (st === 'cancelled') return;
      if (st === 'on_hold' && !bill.isUdhar) return;
      const udharBreak = getBillUdharBreakdown(bill);
      if (udharBreak.isUdhar && !udharBreak.isPartialUdhar) {
        return;
      }
      const rawBillTotal = Number(bill.total) || 0;
      const billTotal = udharBreak.isPartialUdhar ? udharBreak.paidAmount : rawBillTotal;
      const paidRatio =
        udharBreak.isPartialUdhar && rawBillTotal > 0 ? udharBreak.paidAmount / rawBillTotal : 1;
      if (billTotal <= 0 || paidRatio <= 0) return;
      const ts = new Date(bill.date).getTime();
      const d = new Date(bill.date);
      if (!isNaN(d.getTime())) {
        const dow = d.getDay();
        dayOfWeekTotals[dow] += billTotal;
        dayOfWeekCounts[dow] += 1;

        const hr = d.getHours();
        if (hr >= 6 && hr < 12) {
          timeBuckets[0].revenue += billTotal;
          timeBuckets[0].bills += 1;
        } else if (hr >= 12 && hr < 17) {
          timeBuckets[1].revenue += billTotal;
          timeBuckets[1].bills += 1;
        } else if (hr >= 17 && hr < 21) {
          timeBuckets[2].revenue += billTotal;
          timeBuckets[2].bills += 1;
        } else {
          timeBuckets[3].revenue += billTotal;
          timeBuckets[3].bills += 1;
        }
      }

      if (ts >= sevenDaysAgo) {
        revenueLast7d += billTotal;
        billsLast7d += 1;
      } else if (ts >= now - 14 * 86400000 && ts < sevenDaysAgo) {
        revenuePrev7d += billTotal;
      }

      const items = Array.isArray(bill.items) ? bill.items : [];
      items.forEach((item: any) => {
        const key = String(item.productId || item.name || '').toLowerCase().trim();
        const nameKey = String(item.name || '').toLowerCase().trim();
        const qty = Number(item.quantity) || 1;
        const price = Number(item.price) || 0;
        const unitCost = resolveItemUnitCost(item, ts);
        const hasBuyPrice = unitCost > 0;
        const itemProfit = hasBuyPrice ? qty * (price - unitCost) * paidRatio : 0;
        const itemCogs = hasBuyPrice ? qty * unitCost * paidRatio : 0;
        const itemRev = qty * price * paidRatio;

        if (ts >= sevenDaysAgo) {
          sold7dById[key] = (sold7dById[key] || 0) + qty;
          if (nameKey && nameKey !== key) sold7dById[nameKey] = (sold7dById[nameKey] || 0) + qty;
        }
        if (ts >= thirtyDaysAgo) {
          sold30dById[key] = (sold30dById[key] || 0) + qty;
          rev30dById[key] = (rev30dById[key] || 0) + itemRev;
          cogs30dById[key] = (cogs30dById[key] || 0) + itemCogs;
          profit30dById[key] = (profit30dById[key] || 0) + itemProfit;
          if (nameKey && nameKey !== key) {
            sold30dById[nameKey] = (sold30dById[nameKey] || 0) + qty;
            rev30dById[nameKey] = (rev30dById[nameKey] || 0) + itemRev;
            cogs30dById[nameKey] = (cogs30dById[nameKey] || 0) + itemCogs;
            profit30dById[nameKey] = (profit30dById[nameKey] || 0) + itemProfit;
          }
        }
      });

      // Co-purchase basket analysis (ONLY for products that currently exist in the user's catalog)
      for (let i = 0; i < items.length; i++) {
        for (let j = i + 1; j < items.length; j++) {
          const itemA = items[i];
          const itemB = items[j];
          const prodA =
            catalogById.get(String(itemA?.productId || '').toLowerCase().trim()) ||
            catalogByName.get(String(itemA?.name || '').toLowerCase().trim());
          const prodB =
            catalogById.get(String(itemB?.productId || '').toLowerCase().trim()) ||
            catalogByName.get(String(itemB?.name || '').toLowerCase().trim());

          // Skip if either item is not in the user's existing products list
          if (!prodA || !prodB || prodA.id === prodB.id) continue;

          const n1 = prodA.name;
          const n2 = prodB.name;
          const p1 = Number(prodA.price) || 0;
          const p2 = Number(prodB.price) || 0;
          const sorted =
            n1.localeCompare(n2) <= 0
              ? { aName: n1, bName: n2, aPrice: p1, bPrice: p2 }
              : { aName: n2, bName: n1, aPrice: p2, bPrice: p1 };
          const pKey = `${sorted.aName.toLowerCase()}___${sorted.bName.toLowerCase()}`;
          if (!pairMap[pKey]) {
            pairMap[pKey] = { ...sorted, count: 0 };
          }
          pairMap[pKey].count += 1;
        }
      }
    });

    // Analyze each existing product in the catalog
    const analyzedProducts = products.map((p) => {
      const idKey = String(p.id || '').toLowerCase().trim();
      const nameKey = String(p.name || '').toLowerCase().trim();
      const units7d = Math.max(sold7dById[idKey] || 0, sold7dById[nameKey] || 0);
      const units30d = Math.max(
        sold30dById[idKey] || 0,
        sold30dById[nameKey] || 0,
        Number(p.soldCount) || 0
      );
      const rev30d = Math.max(
        rev30dById[idKey] || 0,
        rev30dById[nameKey] || 0,
        units30d * (Number(p.price) || 0)
      );
      const stock = Number(p.stock) || 0;
      const price = Number(p.price) || 0;
      const activeBuyCost = getEffectiveProductCost(p, now);
      const hasBuyPrice = activeBuyCost > 0;
      const unitProfit = hasBuyPrice ? price - activeBuyCost : 0;
      const hasRecorded30dBills =
        profit30dById[idKey] !== undefined || profit30dById[nameKey] !== undefined;
      const profit30d = hasRecorded30dBills
        ? Math.max(
            profit30dById[idKey] ?? -Infinity,
            profit30dById[nameKey] ?? -Infinity
          )
        : hasBuyPrice
        ? units30d * (price - activeBuyCost)
        : 0;

      const dailyVelocity = units7d > 0 ? units7d / 7 : units30d / 30;
      const weeklyVelocity = Math.round(dailyVelocity * 7 * 10) / 10;
      const daysOfStockLeft =
        dailyVelocity > 0 ? Math.round(stock / dailyVelocity) : stock === 0 ? 0 : 99;

      const isFrozenProd = String(p.category || '').trim().toLowerCase() === 'frozen';
      const lowStockCutoff = isFrozenProd ? 50 : 5;

      // Recommended quantity to buy for next 14 days of demand + safety buffer (respecting Frozen <=50 floor)
      const target14dStock = Math.max(isFrozenProd ? 60 : 15, Math.ceil(dailyVelocity * 14) + 6);
      const recommendedBuyQty = Math.max(5, target14dStock - stock);
      const coveragePct = Math.min(100, Math.round((stock / Math.max(1, target14dStock)) * 100));
      let urgency: 'critical' | 'soon' | 'buffer' | 'healthy' = 'healthy';
      let statusLabel = 'Healthy stock';
      let reason = '';
      if (stock <= 0) {
        urgency = 'critical';
        statusLabel = 'Out of stock (0)';
        reason =
          units30d > 0
            ? `Sold ${units30d} units recently · Refill urgently`
            : '0 units on shelf · Refill to avoid missed sales';
      } else if (stock <= lowStockCutoff || (dailyVelocity > 0.4 && daysOfStockLeft <= 4)) {
        urgency = 'soon';
        statusLabel = `Low stock (${stock} left)`;
        reason =
          daysOfStockLeft <= 4 && dailyVelocity > 0
            ? `Lasts ~${Math.max(1, daysOfStockLeft)}d at current sales pace`
            : `Near stockout threshold · Sold ${units30d} units`;
      } else if (units30d >= 4 && stock < target14dStock) {
        urgency = 'buffer';
        statusLabel = `Fast seller (${stock} in stock)`;
        reason = `Selling ~${Math.max(1, Math.round(weeklyVelocity))}/wk · Top up for 14d demand`;
      } else {
        reason = `${stock} in stock · ${units30d} sold in 30d`;
      }

      return {
        ...p,
        stock,
        price,
        activeBuyCost,
        unitProfit,
        profit30d,
        units7d,
        units30d,
        rev30d,
        dailyVelocity,
        weeklyVelocity,
        daysOfStockLeft,
        target14dStock,
        recommendedBuyQty,
        coveragePct,
        urgency,
        statusLabel,
        reason,
      };
    });

    // Strict restock queue from existing products only
    const buyNextList = analyzedProducts
      .filter((p) => p.urgency !== 'healthy')
      .sort((a, b) => {
        const rank = { critical: 3, soon: 2, buffer: 1, healthy: 0 };
        if (rank[b.urgency] !== rank[a.urgency]) return rank[b.urgency] - rank[a.urgency];
        return b.units30d - a.units30d || a.stock - b.stock;
      });

    // If all existing products have healthy stock, show the top most-sold existing items with their next refill qty
    const topWatchList =
      buyNextList.length > 0
        ? buyNextList
        : [...analyzedProducts]
            .sort((a, b) => b.units30d - a.units30d || a.stock - b.stock)
            .slice(0, 5)
            .map((p) => ({
              ...p,
              urgency: 'buffer' as const,
              statusLabel: `${p.stock} in stock`,
              recommendedBuyQty: Math.max(5, Math.ceil(p.dailyVelocity * 7) || 10),
              coveragePct: 100,
              reason: `Well stocked (${p.units30d} sold) · Next cycle refill`,
            }));

    const totalBuyUnits = topWatchList
      .slice(0, 6)
      .reduce((sum, item) => sum + item.recommendedBuyQty, 0);

    const estRestockBudget = topWatchList
      .slice(0, 6)
      .reduce(
        (sum, item) =>
          sum + item.recommendedBuyQty * (item.activeBuyCost > 0 ? item.activeBuyCost : item.price),
        0
      );

    // Category Revenue Breakdown (from existing products)
    const totalCatalogRev30d = Math.max(
      1,
      analyzedProducts.reduce((sum, p) => sum + p.rev30d, 0)
    );
    const categoryMap: Record<
      string,
      { name: string; revenue: number; profit: number; units: number; itemCount: number; stockUnits: number }
    > = {};
    analyzedProducts.forEach((p) => {
      const rawCat = String(p.category || 'General').trim();
      const catName = rawCat.charAt(0).toUpperCase() + rawCat.slice(1).toLowerCase();
      if (!categoryMap[catName]) {
        categoryMap[catName] = {
          name: catName,
          revenue: 0,
          profit: 0,
          units: 0,
          itemCount: 0,
          stockUnits: 0,
        };
      }
      categoryMap[catName].revenue += p.rev30d;
      categoryMap[catName].profit += p.profit30d;
      categoryMap[catName].units += p.units30d;
      categoryMap[catName].itemCount += 1;
      categoryMap[catName].stockUnits += p.stock;
    });

    const categoryBreakdown = Object.values(categoryMap)
      .sort((a, b) => b.revenue - a.revenue || b.units - a.units)
      .map((c) => ({
        ...c,
        sharePct: Math.max(4, Math.round((c.revenue / totalCatalogRev30d) * 100)),
      }));

    // Top Champions vs Slow/Overstocked Catalog Items
    const topChampions = [...analyzedProducts]
      .sort((a, b) => b.rev30d - a.rev30d || b.units30d - a.units30d)
      .slice(0, 5)
      .map((item) => ({
        ...item,
        revSharePct: Math.round((item.rev30d / totalCatalogRev30d) * 100),
      }));

    const maxChampionRev = Math.max(1, topChampions[0]?.rev30d || 1);

    const slowMovers = analyzedProducts
      .filter((p) => p.stock >= 5 && p.units30d <= 1)
      .sort((a, b) => b.stock * b.price - a.stock * a.price)
      .slice(0, 4);

    const lockedCapital = slowMovers.reduce((sum, item) => sum + item.stock * item.price, 0);

    // 7-Day Forecast & Peak Day
    const projectedNext7d =
      revenueLast7d > 0
        ? Math.round(
            revenueLast7d *
              (revenuePrev7d > 0
                ? Math.min(1.25, Math.max(0.85, revenueLast7d / revenuePrev7d))
                : 1.08)
          )
        : Math.round((totalAmount / 30) * 7);

    const growthPct =
      revenuePrev7d > 0
        ? Math.round(((revenueLast7d - revenuePrev7d) / revenuePrev7d) * 100)
        : revenueLast7d > 0
        ? 12
        : 0;

    const completedBills = bills.filter((b) => {
      const st = String(b.status || '');
      return st !== 'on_hold' && st !== 'on_udhar' && st !== 'cancelled' && !b.isUdhar;
    });
    const avgOrderValue =
      completedBills.length > 0
        ? Math.round(
            completedBills.reduce((s, b) => s + (Number(b.total) || 0), 0) / completedBills.length
          )
        : 0;

    const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const shortDays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    let bestDowIdx = 0;
    for (let i = 1; i < 7; i++) {
      if (dayOfWeekTotals[i] > dayOfWeekTotals[bestDowIdx]) {
        bestDowIdx = i;
      }
    }
    const maxDowRev = Math.max(1, ...dayOfWeekTotals);
    const weekdayBreakdown = shortDays.map((label, idx) => ({
      label,
      total: dayOfWeekTotals[idx],
      count: dayOfWeekCounts[idx],
      pct: Math.max(8, Math.round((dayOfWeekTotals[idx] / maxDowRev) * 100)),
      isPeak: dayOfWeekTotals[bestDowIdx] > 0 && idx === bestDowIdx,
    }));

    const peakDayName =
      dayOfWeekTotals[bestDowIdx] > 0 ? dayNames[bestDowIdx] : 'No peak day yet';

    // Time-of-day rush hour calculations
    const maxShiftRev = Math.max(1, ...timeBuckets.map((b) => b.revenue));
    let bestShiftIdx = 0;
    for (let i = 1; i < timeBuckets.length; i++) {
      if (timeBuckets[i].revenue > timeBuckets[bestShiftIdx].revenue) {
        bestShiftIdx = i;
      }
    }
    const shiftBreakdown = timeBuckets.map((b, idx) => ({
      ...b,
      pct: b.revenue > 0 ? Math.max(10, Math.round((b.revenue / maxShiftRev) * 100)) : 6,
      isPeak: timeBuckets[bestShiftIdx].revenue > 0 && idx === bestShiftIdx,
    }));

    // Real Co-Purchased Pairs (Strictly from existing catalog products)
    const realPairs = Object.values(pairMap)
      .sort((a, b) => b.count - a.count)
      .slice(0, 3)
      .map((pair) => {
        const regularTotal = pair.aPrice + pair.bPrice;
        return {
          title: `${pair.aName} + ${pair.bName}`,
          regularPrice: regularTotal,
          count: pair.count,
          frequencyLabel: `Bought together in ${pair.count} ${pair.count === 1 ? 'bill' : 'bills'}`,
        };
      });

    return {
      topWatchList,
      hasUrgentRestock: buyNextList.length > 0,
      totalBuyUnits,
      estRestockBudget,
      categoryBreakdown,
      topChampions,
      maxChampionRev,
      slowMovers,
      lockedCapital,
      projectedNext7d,
      revenueLast7d,
      billsLast7d,
      growthPct,
      avgOrderValue,
      peakDayName,
      weekdayBreakdown,
      shiftBreakdown,
      combos: realPairs,
    };
  }, [products, bills, totalAmount]);

  // Copy Wholesale Shopping List (Strictly existing catalog products)
  const handleCopyShoppingList = () => {
    triggerHaptic('selection');
    const lines = [
      `SHOP RESTOCK LIST (${new Date().toLocaleDateString()})`,
      '----------------------------------------',
      ...aiInsights.topWatchList.slice(0, 6).map(
        (item, idx) =>
          `${idx + 1}. ${item.name} — Buy +${item.recommendedBuyQty} units (In stock: ${item.stock} · ₹${formatPrice(item.price)}/u)`
      ),
      '----------------------------------------',
      `Total to Buy: ${aiInsights.totalBuyUnits} units · Est. Value: ₹${formatPrice(aiInsights.estRestockBudget)}`,
    ];
    const text = lines.join('\n');
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
    setCopiedShoppingList(true);
    setTimeout(() => setCopiedShoppingList(false), 2200);
  };

  // Copy AI Advisor Response
  const handleCopyAiAdvice = () => {
    if (!aiResponse) return;
    triggerHaptic('selection');
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(aiResponse).catch(() => {});
    }
    setCopiedAiAdvice(true);
    setTimeout(() => setCopiedAiAdvice(false), 2000);
  };

  // Run Live Gemini AI Strategy Analysis (Strictly grounded in existing catalog)
  const runAiAdvisorQuery = async (promptText: string, label?: string) => {
    const clean = promptText.trim();
    if (!clean || aiLoading) return;
    triggerHaptic('medium');
    setActivePromptLabel(label || clean);
    setAiLoading(true);
    setAiResponse('');

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayBills = bills.filter((b) => {
      const st = String(b.status || '');
      return (
        new Date(b.date).getTime() >= today.getTime() &&
        st !== 'on_hold' &&
        st !== 'on_udhar' &&
        st !== 'cancelled' &&
        !b.isUdhar
      );
    });
    const todayRev = todayBills.reduce((s, b) => s + (Number(b.total) || 0), 0);

    const storeCtx: StoreContext = {
      products,
      recentBills: bills.slice(0, 15),
      otherCosts: otherCostsList,
      totalRevenueToday: todayRev,
      billsCountToday: todayBills.length,
    };

    const catalogGroundedPrompt = `${clean} (IMPORTANT: Only reference and recommend products that already exist in my current catalog list. Do not suggest products that are not in my catalog.)`;

    try {
      await askGeminiAssistantStream(
        catalogGroundedPrompt,
        [],
        storeCtx,
        (chunkText) => {
          setAiResponse(chunkText);
        },
        (finalData) => {
          setAiResponse(finalData.reply || '');
          setAiLoading(false);
          triggerHaptic('light');
        }
      );
    } catch {
      setAiLoading(false);
    }
  };

  // Touch/Pointer Drag helper so sliders slide smoothly on both tap AND finger-drag on mobile
  const handleTimeframePointerMove = (e: React.TouchEvent | React.MouseEvent) => {
    const track = timeframeTrackRef.current;
    if (!track) return;
    const clientX = 'touches' in e ? e.touches[0]?.clientX : e.buttons === 1 ? e.clientX : null;
    if (clientX == null) return;
    const rect = track.getBoundingClientRect();
    const relX = clientX - rect.left;
    const nextTab: TimeframeTab = relX < rect.width / 2 ? '30days' : 'year';
    if (nextTab !== activeTab) {
      triggerHaptic('selection');
      setActiveTab(nextTab);
    }
  };

  const aiTabs: { id: AiFeatureTab; label: string; icon: React.ReactNode }[] = [
    { id: 'buy_next', label: 'Buy Next', icon: <ShoppingBag size={13} /> },
    { id: 'velocity', label: 'Velocity', icon: <Flame size={13} /> },
    { id: 'patterns', label: 'Patterns', icon: <BarChart3 size={13} /> },
    { id: 'advisor', label: 'Ask AI', icon: <Sparkles size={13} /> },
  ];

  const activeAiTabIndex = Math.max(
    0,
    aiTabs.findIndex((t) => t.id === aiTab)
  );

  const handleAiTrackTouchMove = (e: React.TouchEvent) => {
    const track = aiTrackRef.current;
    if (!track || !e.touches[0]) return;
    const rect = track.getBoundingClientRect();
    const relX = Math.max(0, Math.min(rect.width - 1, e.touches[0].clientX - rect.left));
    const idx = Math.min(
      aiTabs.length - 1,
      Math.max(0, Math.floor((relX / rect.width) * aiTabs.length))
    );
    const next = aiTabs[idx]?.id;
    if (next && next !== aiTab) {
      triggerHaptic('selection');
      setAiTab(next);
    }
  };

  const pageTransition = useOptimizedTransition({ duration: 0.22, ease: [0.22, 1, 0.36, 1] });
  const gpuClass = useHardwareAcceleration();

  // Clean formatter for AI responses so markdown symbols don't look messy
  const formattedAiLines = useMemo(() => {
    if (!aiResponse) return [];
    return aiResponse
      .split('\n')
      .map((line) => line.replace(/\*\*/g, '').trim())
      .filter((line) => line.length > 0);
  }, [aiResponse]);

  if (!isAdmin) {
    return <Navigate to="/admin" replace />;
  }

  const netStoreProfit = grossProductProfit - otherCostsAmount;
  const grossMarginPct =
    totalAmount > 0 ? Math.round((grossProductProfit / totalAmount) * 100) : 0;
  const netRetentionPct =
    totalAmount > 0 ? Math.max(0, Math.round((netStoreProfit / totalAmount) * 100)) : 100;

  return (
    <motion.div
      initial={{ opacity: 0, y: 8, scale: 0.992 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      exit={{ opacity: 0, y: -4, scale: 0.992, transition: { duration: 0.11, ease: [0.32, 0, 0.67, 0] } }}
      transition={pageTransition}
      className={`min-h-full flex flex-col pb-6 px-4 pt-12 w-full max-w-lg mx-auto ${gpuClass}`}
    >
      {/* Top Bar: Back + Title + Z-Report Trigger */}
      <motion.header
        initial={{ opacity: 0, y: -10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: 'spring', stiffness: 460, damping: 32, mass: 0.7 }}
        className="mb-4 flex items-center justify-between gap-3"
      >
        <div className="flex items-center gap-3 min-w-0">
          <motion.button
            whileHover={{ scale: 1.06, x: -2 }}
            whileTap={{ scale: 0.92 }}
            transition={{ type: 'spring', stiffness: 520, damping: 28 }}
            type="button"
            onClick={() => {
              triggerHaptic('heavy');
              navigate(-1);
            }}
            className="w-10 h-10 shrink-0 flex items-center justify-center bg-slate-200/80 dark:bg-slate-800 rounded-full transition-colors text-slate-700 dark:text-slate-200 cursor-pointer"
          >
            <ArrowLeft size={19} />
          </motion.button>
          <h1 className="text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white truncate">
            Analytics
          </h1>
        </div>

        <motion.button
          whileHover={{ scale: 1.04, y: -1 }}
          whileTap={{ scale: 0.94 }}
          transition={{ type: 'spring', stiffness: 520, damping: 28 }}
          type="button"
          onClick={() => {
            triggerHaptic('medium');
            const defaultPreset = getDefaultZReportPreset(bills, getAppBusinessDate());
            setZReportDatePreset(defaultPreset);
            setIsZReportOpen(true);
          }}
          className="h-10 px-3.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold flex items-center gap-1.5 shadow-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <FileText size={14} />
          <span>Z-Report</span>
        </motion.button>
      </motion.header>

      {/* Timeframe Segmented Control */}
      <div
        ref={timeframeTrackRef}
        onTouchStart={handleTimeframePointerMove}
        onTouchMove={handleTimeframePointerMove}
        onPointerMove={(e) => {
          if (e.buttons === 1) handleTimeframePointerMove(e);
        }}
        className="relative grid grid-cols-2 p-1 mb-4 bg-slate-200/70 dark:bg-slate-900/90 border border-slate-200/80 dark:border-slate-800 rounded-2xl select-none touch-pan-y isolate"
      >
        <div
          aria-hidden="true"
          style={{
            width: 'calc((100% - 8px) / 2)',
            transform: `translate3d(${activeTab === '30days' ? 0 : 100}%, 0, 0)`,
            transition: 'transform 260ms cubic-bezier(0.22, 1, 0.36, 1)',
          }}
          className="absolute top-1 bottom-1 left-1 bg-white dark:bg-slate-800 border border-slate-200/60 dark:border-slate-700/80 rounded-xl shadow-2xs pointer-events-none will-change-transform"
        />
        {(
          [
            { id: '30days', label: '30 Days' },
            { id: 'year', label: '1 Year' },
          ] as const
        ).map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                if (activeTab !== tab.id) {
                  triggerHaptic('selection');
                  setActiveTab(tab.id);
                }
              }}
              className={`relative z-10 h-9 px-4 text-xs font-bold rounded-xl outline-none transition-colors duration-200 flex items-center justify-center whitespace-nowrap cursor-pointer ${
                active
                  ? 'text-slate-900 dark:text-white'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Unified Financial Overview & Profit Ledger Card */}
      <motion.div
        initial={{ opacity: 0, y: 14, scale: 0.985 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ type: 'spring', stiffness: 440, damping: 32, mass: 0.72, delay: 0.04 }}
        className="rounded-3xl tactile-surface border border-slate-200/80 dark:border-white/[0.07] shadow-xs overflow-hidden mb-5"
      >
        {/* Card Header: Gross Sales + Buy Prices Action */}
        <div className="p-4 pb-2 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400 block">
              {activeTab === '30days' ? '30-day gross sales' : '12-month gross sales'}
            </span>
            <motion.p
              key={`${activeTab}-${totalAmount}`}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ type: 'spring', stiffness: 500, damping: 30 }}
              className="text-3xl font-semibold tracking-tight text-slate-900 dark:text-white mt-0.5 font-mono tabular-nums truncate"
            >
              ₹{formatPrice(totalAmount)}
            </motion.p>
          </div>

          <button
            type="button"
            onClick={() => {
              triggerHaptic('light');
              navigate('/admin?view=costs');
            }}
            className="h-8 px-3 rounded-xl bg-slate-100 dark:bg-slate-800/90 hover:bg-slate-200/70 dark:hover:bg-slate-800 border border-slate-200/80 dark:border-white/[0.07] text-xs font-medium text-slate-700 dark:text-slate-200 flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-[transform,background-color] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.98] cursor-pointer"
          >
            <Tag size={13} strokeWidth={1.75} className="text-slate-500 dark:text-slate-400" />
            <span>Buy prices</span>
            <span className="font-mono tabular-nums text-slate-400 dark:text-slate-500">
              {costConfigSummary.configuredCount}/{costConfigSummary.totalProducts}
            </span>
          </button>
        </div>

        {/* Trend Chart */}
        <div ref={chartContainerRef} className="h-44 min-h-[176px] w-full min-w-[200px] px-2">
          {chartReadyWidth > 0 && (
            <ResponsiveContainer width="100%" height={176} minWidth={100} minHeight={176}>
              {activeTab === '30days' ? (
                <AreaChart data={chartData} margin={{ top: 8, right: 8, left: 8, bottom: 0 }}>
                  <defs>
                    <linearGradient id="colorTotal" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#4f46e5" stopOpacity={0.26} />
                      <stop offset="95%" stopColor="#4f46e5" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(148,163,184,0.18)" />
                  <XAxis
                    dataKey="name"
                    axisLine={false}
                    tickLine={false}
                    ticks={[1, 6, 11, 17, 22, 29].map((idx) => chartData[idx]?.name).filter((v): v is string => Boolean(v))}
                    interval={0}
                    tick={({ x, y, payload }: any) => {
                      const isLast = payload?.value === chartData[chartData.length - 1]?.name;
                      return (
                        <text
                          x={isLast ? Number(x) - 2 : x}
                          y={Number(y) + 12}
                          fill="#64748b"
                          fontSize={10}
                          textAnchor={isLast ? 'end' : 'middle'}
                        >
                          {payload?.value}
                        </text>
                      );
                    }}
                  />
                  <Tooltip
                    contentStyle={{
                      borderRadius: '14px',
                      border: '1px solid rgba(148,163,184,0.2)',
                      boxShadow: '0 8px 24px rgba(0,0,0,0.12)',
                      background: 'rgba(15,23,42,0.92)',
                      color: '#fff',
                      fontSize: '12px',
                    }}
                    itemStyle={{ color: '#818cf8', fontWeight: 700 }}
                  />
                  <Area
                    type="monotone"
                    dataKey="total"
                    name="Sales"
                    stroke="#4f46e5"
                    strokeWidth={2.5}
                    fillOpacity={1}
                    fill="url(#colorTotal)"
                    animationDuration={400}
                  />
                </AreaChart>
              ) : (
                <BarChart data={chartData} margin={{ top: 8, right: 8, left: 8, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(148,163,184,0.18)" />
                  <XAxis
                    dataKey="name"
                    axisLine={false}
                    tickLine={false}
                    tick={{ fontSize: 10, fill: '#64748b' }}
                  />
                  <Tooltip
                    contentStyle={{
                      borderRadius: '14px',
                      border: '1px solid rgba(148,163,184,0.2)',
                      boxShadow: '0 8px 24px rgba(0,0,0,0.12)',
                      background: 'rgba(15,23,42,0.92)',
                      color: '#fff',
                      fontSize: '12px',
                    }}
                    itemStyle={{ color: '#818cf8', fontWeight: 700 }}
                    cursor={{ fill: 'rgba(79, 70, 229, 0.06)' }}
                  />
                  <Bar
                    dataKey="total"
                    name="Sales"
                    fill="#4f46e5"
                    radius={[5, 5, 0, 0]}
                    animationDuration={400}
                  />
                </BarChart>
              )}
            </ResponsiveContainer>
          )}
        </div>

        {/* Unslopped P&L Ledger: 2-Column Cost & Margin Split + Full-Width Net Profit Bar */}
        <div className="border-t border-slate-200/70 dark:border-white/[0.06] bg-slate-50/50 dark:bg-slate-950/30">
          <div className="grid grid-cols-2 divide-x divide-slate-200/70 dark:divide-white/[0.06]">
            {/* Left Column: Buy cost */}
            <div className="px-4 py-3.5 min-w-0">
              <span className="text-xs text-slate-500 dark:text-slate-400 block">
                Buy cost
              </span>
              <span className="text-xl font-semibold font-mono tabular-nums tracking-tight text-slate-900 dark:text-slate-100 mt-1 block">
                ₹{formatPrice(totalCogs)}
              </span>
              <span className="text-xs font-mono tabular-nums text-slate-400 dark:text-slate-500 mt-0.5 block">
                COGS total
              </span>
            </div>

            {/* Right Column: Product profit */}
            <div className="px-4 py-3.5 min-w-0">
              <span className="text-xs text-slate-500 dark:text-slate-400 block">
                {grossProductProfit >= 0 ? 'Product profit' : 'Product loss'}
              </span>
              <span
                className={`text-xl font-semibold font-mono tabular-nums tracking-tight mt-1 block ${
                  grossProductProfit >= 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {formatSignedMoney(grossProductProfit)}
              </span>
              <span
                className={`text-xs font-mono tabular-nums mt-0.5 block ${
                  grossProductProfit >= 0
                    ? 'text-emerald-600/80 dark:text-emerald-400/80'
                    : 'text-rose-600/80 dark:text-rose-400/80'
                }`}
              >
                {grossMarginPct}% margin
              </span>
            </div>
          </div>

          {/* Bottom Full-Width Summary Row: Net Profit */}
          <div className="px-4 py-3 border-t border-slate-200/70 dark:border-white/[0.06] bg-slate-100/60 dark:bg-white/[0.02] flex items-center justify-between gap-3">
            <div className="min-w-0">
              <span className="text-xs font-medium text-slate-800 dark:text-slate-200 block">
                {netStoreProfit >= 0 ? 'Net profit' : 'Net loss'}
              </span>
              <span className="text-xs font-mono tabular-nums text-slate-400 dark:text-slate-500 block">
                {otherCostsAmount > 0
                  ? `After ₹${formatPrice(otherCostsAmount)} outlays`
                  : 'After store outlays'}
              </span>
            </div>
            <span
              className={`text-xl font-semibold font-mono tabular-nums tracking-tight shrink-0 ${
                netStoreProfit >= 0
                  ? 'text-indigo-600 dark:text-indigo-400'
                  : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              {formatSignedMoney(netStoreProfit)}
            </span>
          </div>
        </div>
      </motion.div>

      {/* ========================================================================
          STORE INTELLIGENCE HUB (Unslopped Ledger Craft — Top Half Untouched)
         ======================================================================== */}
      <section className="flex-1 flex flex-col pt-1 space-y-3">
        {/* Section Header + Segmented Navigation Track */}
        <div className="space-y-3">
          <div className="flex items-end justify-between gap-3 px-1">
            <div className="min-w-0">
              <h2 className="text-base font-semibold tracking-tight text-slate-900 dark:text-slate-100">
                Store intelligence
              </h2>
              <p className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5">
                {products.length} products · {bills.length} bills synced
              </p>
            </div>

            {aiTab === 'buy_next' && products.length > 0 && (
              <button
                type="button"
                onClick={handleCopyShoppingList}
                className="h-9 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium flex items-center gap-1.5 shadow-xs transition-[transform,background-color] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.98] whitespace-nowrap shrink-0 cursor-pointer"
              >
                {copiedShoppingList ? (
                  <>
                    <Check size={14} strokeWidth={1.75} />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy size={14} strokeWidth={1.75} />
                    <span>Copy order</span>
                  </>
                )}
              </button>
            )}

            {aiTab === 'advisor' && !aiLoading && aiResponse && (
              <button
                type="button"
                onClick={handleCopyAiAdvice}
                className="h-9 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium flex items-center gap-1.5 shadow-xs transition-[transform,background-color] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.98] whitespace-nowrap shrink-0 cursor-pointer"
              >
                {copiedAiAdvice ? (
                  <>
                    <Check size={14} strokeWidth={1.75} />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy size={14} strokeWidth={1.75} />
                    <span>Copy brief</span>
                  </>
                )}
              </button>
            )}
          </div>

          {/* Segmented Control Track (echoes top Timeframe control with uniform icons) */}
          <div
            ref={aiTrackRef}
            onTouchStart={handleAiTrackTouchMove}
            onTouchMove={handleAiTrackTouchMove}
            onPointerMove={(e) => {
              if (e.buttons !== 1) return;
              const rect = e.currentTarget.getBoundingClientRect();
              if (rect.width <= 0) return;
              const relX = Math.max(0, Math.min(rect.width - 1, e.clientX - rect.left));
              const idx = Math.min(
                aiTabs.length - 1,
                Math.max(0, Math.floor((relX / rect.width) * aiTabs.length))
              );
              const next = aiTabs[idx]?.id;
              if (next && next !== aiTab) {
                triggerHaptic('selection');
                setAiTab(next);
              }
            }}
            className="relative grid grid-cols-4 p-1 bg-slate-200/70 dark:bg-slate-900/90 border border-slate-200/80 dark:border-slate-800 rounded-2xl select-none touch-pan-y isolate"
          >
            <div
              aria-hidden="true"
              style={{
                width: 'calc((100% - 8px) / 4)',
                transform: `translate3d(${activeAiTabIndex * 100}%, 0, 0)`,
                transition: perfMode ? 'none' : 'transform 240ms cubic-bezier(0.22, 1, 0.36, 1)',
              }}
              className="absolute top-1 bottom-1 left-1 bg-white dark:bg-slate-800 border border-slate-200/70 dark:border-slate-700/80 rounded-xl shadow-2xs pointer-events-none will-change-transform"
            />
            {aiTabs.map((tab) => {
              const active = aiTab === tab.id;
              const TabIcon =
                tab.id === 'buy_next'
                  ? ShoppingBag
                  : tab.id === 'velocity'
                  ? Flame
                  : tab.id === 'patterns'
                  ? BarChart3
                  : Zap;

              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    if (aiTab !== tab.id) {
                      triggerHaptic('selection');
                      setAiTab(tab.id);
                    }
                  }}
                  className={`relative z-10 h-9 px-2 text-xs font-medium rounded-xl outline-none transition-colors duration-150 flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'text-slate-900 dark:text-white'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  <TabIcon
                    size={14}
                    strokeWidth={1.75}
                    className={active ? 'text-indigo-600 dark:text-indigo-400 shrink-0' : 'shrink-0'}
                  />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Store Intelligence Content Area */}
        <AnimatePresence mode="wait">
          {/* ====================================================================
              TAB 1: BUY NEXT (Unified Wholesale Restock Ledger + Order Rows)
             ==================================================================== */}
          {aiTab === 'buy_next' && (
            <motion.div
              key="ai-tab-buy-next"
              initial={perfMode ? false : { opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={perfMode ? undefined : { opacity: 0, y: -4 }}
              transition={perfMode ? { duration: 0 } : { duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
              className="space-y-3 flex-1 flex flex-col transform-gpu"
            >
              {products.length === 0 ? (
                <div className="rounded-3xl tactile-surface border border-slate-200/80 dark:border-white/[0.07] shadow-xs py-12 px-6 text-center">
                  <div className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200/70 dark:border-white/[0.06] text-slate-500 dark:text-slate-400 flex items-center justify-center mx-auto mb-3">
                    <ShoppingBag size={18} strokeWidth={1.5} />
                  </div>
                  <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                    No products in catalog
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    Add products in Stock to calculate 14-day restock targets
                  </p>
                </div>
              ) : (
                <div className="rounded-3xl tactile-surface border border-slate-200/80 dark:border-white/[0.07] shadow-xs overflow-hidden">
                  {/* Recessed 2-Column Restock Totals Strip */}
                  <div className="grid grid-cols-2 divide-x divide-slate-200/70 dark:divide-white/[0.07] bg-slate-50/70 dark:bg-slate-950/40 border-b border-slate-200/70 dark:border-white/[0.07]">
                    <div className="p-4 min-w-0">
                      <span className="text-xs text-slate-500 dark:text-slate-400 block">
                        14-day restock plan
                      </span>
                      <div className="mt-1 flex items-baseline gap-1.5 flex-wrap font-mono tabular-nums">
                        <span className="text-2xl font-semibold text-indigo-600 dark:text-indigo-400">
                          +{aiInsights.totalBuyUnits}
                        </span>
                        <span className="text-xs text-slate-500 dark:text-slate-400">units</span>
                      </div>
                      <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5 block">
                        {Math.min(6, aiInsights.topWatchList.length)} priority items
                      </span>
                    </div>

                    <div className="p-4 min-w-0 text-right">
                      <span className="text-xs text-slate-500 dark:text-slate-400 block">
                        Est. wholesale outlay
                      </span>
                      <span className="text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-1 block">
                        ₹{formatPrice(aiInsights.estRestockBudget)}
                      </span>
                      <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5 block">
                        {aiInsights.hasUrgentRestock ? 'Urgent queue active' : 'Next cycle top-up'}
                      </span>
                    </div>
                  </div>

                  {/* Ledger Header */}
                  <div className="px-4 py-2.5 border-b border-slate-200/70 dark:border-white/[0.06] flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                    <span>Product & stock cover</span>
                    <span className="font-mono tabular-nums">Order · Outlay</span>
                  </div>

                  {/* Unified Restock Rows */}
                  <div className="divide-y divide-slate-200/70 dark:divide-white/[0.06]">
                    {aiInsights.topWatchList.slice(0, 6).map((item, idx) => {
                      const isCritical = item.urgency === 'critical';
                      const isSoon = item.urgency === 'soon';
                      const imgUrl = getImageUrl(item.image);
                      const unitOutlay = item.activeBuyCost > 0 ? item.activeBuyCost : item.price;

                      return (
                        <motion.div
                          key={item.id || item.name}
                          initial={perfMode ? false : { opacity: 0, y: 6 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={
                            perfMode
                              ? { duration: 0 }
                              : {
                                  duration: 0.22,
                                  ease: [0.22, 1, 0.36, 1],
                                  delay: Math.min(idx * 0.04, 0.2),
                                }
                          }
                          className="relative p-4 space-y-3 tactile-row"
                        >
                          <div
                            aria-hidden="true"
                            className={`absolute left-0 top-3 bottom-3 w-[3px] rounded-r-full ${
                              isCritical
                                ? 'bg-rose-500'
                                : isSoon
                                ? 'bg-amber-500'
                                : 'bg-indigo-500'
                            }`}
                          />

                          <div className="flex items-center justify-between gap-3">
                            <div className="flex items-center gap-3 min-w-0">
                              <div className="w-10 h-10 rounded-lg overflow-hidden shrink-0 bg-slate-100 dark:bg-slate-800 border border-slate-200/80 dark:border-white/[0.07]">
                                {imgUrl ? (
                                  <img
                                    src={imgUrl}
                                    alt={item.name}
                                    referrerPolicy="no-referrer"
                                    className="w-full h-full object-cover"
                                  />
                                ) : (
                                  <ProductImagePlaceholder
                                    name={item.name}
                                    category={item.category}
                                    size={14}
                                    rounded="rounded-lg"
                                    className="w-full h-full"
                                    showBorder={false}
                                    showShadow={false}
                                  />
                                )}
                              </div>

                              <div className="min-w-0">
                                <h4 className="font-medium text-sm text-slate-900 dark:text-slate-100 leading-snug">
                                  {item.name}
                                </h4>
                                <div className="flex items-center gap-1.5 text-xs font-mono tabular-nums mt-0.5">
                                  <span
                                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                      isCritical
                                        ? 'bg-rose-500'
                                        : isSoon
                                        ? 'bg-amber-500'
                                        : 'bg-indigo-500'
                                    }`}
                                  />
                                  <span
                                    className={`font-medium ${
                                      isCritical
                                        ? 'text-rose-600 dark:text-rose-400'
                                        : isSoon
                                        ? 'text-amber-600 dark:text-amber-400'
                                        : 'text-slate-600 dark:text-slate-300'
                                    }`}
                                  >
                                    {item.statusLabel}
                                  </span>
                                </div>
                              </div>
                            </div>

                            <div className="shrink-0 text-right font-mono tabular-nums">
                              <span
                                className={`text-sm font-semibold block whitespace-nowrap ${
                                  isCritical
                                    ? 'text-rose-600 dark:text-rose-400'
                                    : isSoon
                                    ? 'text-amber-600 dark:text-amber-400'
                                    : 'text-indigo-600 dark:text-indigo-400'
                                }`}
                              >
                                +{item.recommendedBuyQty} units
                              </span>
                              <span className="text-xs text-slate-500 dark:text-slate-400 block whitespace-nowrap mt-0.5">
                                ₹{formatPrice(item.recommendedBuyQty * unitOutlay)}
                              </span>
                            </div>
                          </div>

                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between text-xs gap-2">
                              <span className="text-slate-500 dark:text-slate-400">
                                {item.reason}
                              </span>
                              <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300 shrink-0">
                                {item.stock}/{item.target14dStock} (14d)
                              </span>
                            </div>

                            <div className="w-full h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                              <div
                                style={{
                                  width: `${Math.max(6, item.coveragePct)}%`,
                                  transition: perfMode
                                    ? 'none'
                                    : 'width 280ms cubic-bezier(0.22, 1, 0.36, 1)',
                                }}
                                className={`h-full rounded-full ${
                                  isCritical
                                    ? 'bg-rose-500'
                                    : isSoon
                                    ? 'bg-amber-500'
                                    : 'bg-indigo-500'
                                }`}
                              />
                            </div>
                          </div>
                        </motion.div>
                      );
                    })}
                  </div>
                </div>
              )}
            </motion.div>
          )}

          {/* ====================================================================
              TAB 2: VELOCITY (#1 Revenue Spotlight + Runners-Up + Category Mix)
             ==================================================================== */}
          {aiTab === 'velocity' && (
            <motion.div
              key="ai-tab-velocity"
              initial={perfMode ? false : { opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={perfMode ? undefined : { opacity: 0, y: -4 }}
              transition={perfMode ? { duration: 0 } : { duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
              className="space-y-3 flex-1 flex flex-col transform-gpu"
            >
              {aiInsights.topChampions.length === 0 ? (
                <div className="rounded-3xl tactile-surface border border-slate-200/80 dark:border-white/[0.07] shadow-xs py-12 px-6 text-center">
                  <div className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200/70 dark:border-white/[0.06] text-slate-500 dark:text-slate-400 flex items-center justify-center mx-auto mb-3">
                    <Flame size={18} strokeWidth={1.5} />
                  </div>
                  <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                    No 30-day sales recorded yet
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    Complete bills to rank revenue leaders and category mix
                  </p>
                </div>
              ) : (
                <>
                  {/* #1 Revenue Leader Spotlight Card */}
                  {(() => {
                    const leader = aiInsights.topChampions[0];
                    const leaderImg = getImageUrl(leader.image);
                    return (
                      <div className="rounded-3xl tactile-surface border border-slate-200/80 dark:border-white/[0.07] shadow-xs overflow-hidden">
                        <div className="h-[3px] w-full bg-indigo-600 dark:bg-indigo-400" />
                        <div className="p-4 flex items-center justify-between gap-3">
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="w-12 h-12 rounded-lg overflow-hidden shrink-0 bg-slate-100 dark:bg-slate-800 border border-slate-200/80 dark:border-white/[0.07]">
                              {leaderImg ? (
                                <img
                                  src={leaderImg}
                                  alt={leader.name}
                                  referrerPolicy="no-referrer"
                                  className="w-full h-full object-cover"
                                />
                              ) : (
                                <ProductImagePlaceholder
                                  name={leader.name}
                                  category={leader.category}
                                  size={16}
                                  rounded="rounded-lg"
                                  className="w-full h-full"
                                  showBorder={false}
                                  showShadow={false}
                                />
                              )}
                            </div>
                            <div className="min-w-0">
                              <span className="text-xs font-mono tabular-nums text-indigo-600 dark:text-indigo-400 block">
                                #1 leader · 30 days
                              </span>
                              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100 truncate mt-0.5">
                                {leader.name}
                              </h3>
                            </div>
                          </div>

                          <div className="text-right shrink-0 font-mono tabular-nums">
                            <span className="text-xl font-semibold text-slate-900 dark:text-slate-100 block">
                              ₹{formatPrice(leader.rev30d)}
                            </span>
                            <span
                              className={`text-xs font-medium block mt-0.5 ${
                                leader.profit30d >= 0
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {formatSignedMoney(leader.profit30d, true)} net
                            </span>
                          </div>
                        </div>

                        {/* Integrated 3-Column Metrics Strip */}
                        <div className="grid grid-cols-3 divide-x divide-slate-200/70 dark:divide-white/[0.07] border-t border-slate-200/70 dark:border-white/[0.07] bg-slate-50/70 dark:bg-slate-950/40 font-mono tabular-nums">
                          <div className="p-3 text-center min-w-0">
                            <span className="text-xs font-sans text-slate-500 dark:text-slate-400 block">
                              Volume
                            </span>
                            <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 mt-0.5 block truncate">
                              {leader.units30d} sold
                            </span>
                          </div>
                          <div className="p-3 text-center min-w-0">
                            <span className="text-xs font-sans text-slate-500 dark:text-slate-400 block">
                              Unit spread
                            </span>
                            <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 mt-0.5 block truncate">
                              {leader.activeBuyCost > 0
                                ? `₹${formatPrice(leader.activeBuyCost)}→₹${formatPrice(leader.price)}`
                                : `₹${formatPrice(leader.price)}`}
                            </span>
                          </div>
                          <div className="p-3 text-center min-w-0">
                            <span className="text-xs font-sans text-slate-500 dark:text-slate-400 block">
                              Revenue share
                            </span>
                            <span className="text-sm font-semibold text-indigo-600 dark:text-indigo-400 mt-0.5 block">
                              {leader.revSharePct}%
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })()}

                  {/* Runners-Up (#2 to #5) */}
                  {aiInsights.topChampions.length > 1 && (
                    <div className="rounded-3xl tactile-surface border border-slate-200/80 dark:border-white/[0.07] shadow-xs overflow-hidden">
                      <div className="px-4 py-3 border-b border-slate-200/70 dark:border-white/[0.07] bg-slate-50/70 dark:bg-slate-950/40 flex items-center justify-between text-xs">
                        <span className="font-medium text-slate-900 dark:text-slate-100">
                          Top sellers
                        </span>
                        <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          Revenue · Net profit
                        </span>
                      </div>
                      <div className="divide-y divide-slate-200/70 dark:divide-white/[0.06]">
                        {aiInsights.topChampions.slice(1).map((item, idx) => {
                          const rank = idx + 2;
                          const barPct = Math.max(
                            8,
                            Math.round((item.rev30d / aiInsights.maxChampionRev) * 100)
                          );
                          const imgUrl = getImageUrl(item.image);

                          return (
                            <div key={item.id || rank} className="p-4 space-y-2 tactile-row">
                              <div className="flex items-center justify-between gap-3">
                                <div className="flex items-center gap-3 min-w-0">
                                  <span className="w-5 text-xs font-mono tabular-nums text-slate-400 dark:text-slate-500 shrink-0">
                                    #{rank}
                                  </span>
                                  <div className="w-9 h-9 rounded-lg overflow-hidden shrink-0 bg-slate-100 dark:bg-slate-800 border border-slate-200/80 dark:border-white/[0.07]">
                                    {imgUrl ? (
                                      <img
                                        src={imgUrl}
                                        alt={item.name}
                                        referrerPolicy="no-referrer"
                                        className="w-full h-full object-cover"
                                      />
                                    ) : (
                                      <ProductImagePlaceholder
                                        name={item.name}
                                        category={item.category}
                                        size={12}
                                        rounded="rounded-lg"
                                        className="w-full h-full"
                                        showBorder={false}
                                        showShadow={false}
                                      />
                                    )}
                                  </div>
                                  <div className="min-w-0">
                                    <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                                      {item.name}
                                    </p>
                                    <p className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5">
                                      {item.units30d} sold ·{' '}
                                      {item.activeBuyCost > 0
                                        ? `₹${formatPrice(item.activeBuyCost)}→₹${formatPrice(item.price)}`
                                        : `₹${formatPrice(item.price)}`}
                                    </p>
                                  </div>
                                </div>

                                <div className="text-right shrink-0 font-mono tabular-nums">
                                  <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 block">
                                    ₹{formatPrice(item.rev30d)}
                                  </span>
                                  <span
                                    className={`text-xs font-medium block mt-0.5 ${
                                      item.profit30d >= 0
                                        ? 'text-emerald-600 dark:text-emerald-400'
                                        : 'text-rose-600 dark:text-rose-400'
                                    }`}
                                  >
                                    {formatSignedMoney(item.profit30d, true)} · {item.revSharePct}%
                                  </span>
                                </div>
                              </div>

                              <div className="w-full h-1 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                                <div
                                  style={{
                                    width: `${barPct}%`,
                                    transition: perfMode
                                      ? 'none'
                                      : 'width 280ms cubic-bezier(0.22, 1, 0.36, 1)',
                                  }}
                                  className="h-full rounded-full bg-slate-400 dark:bg-slate-500"
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </>
              )}

              {/* Category Allocation Ledger */}
              {aiInsights.categoryBreakdown.length > 0 && (
                <div className="rounded-3xl tactile-surface border border-slate-200/80 dark:border-white/[0.07] shadow-xs overflow-hidden">
                  <div className="p-4 space-y-3 border-b border-slate-200/70 dark:border-white/[0.07]">
                    <div className="flex items-center justify-between text-xs">
                      <h3 className="font-medium text-slate-900 dark:text-slate-100">
                        Category mix (30 days)
                      </h3>
                      <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                        {aiInsights.categoryBreakdown.length} categories
                      </span>
                    </div>

                    <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden flex gap-0.5">
                      {aiInsights.categoryBreakdown.map((cat, idx) => {
                        const colors = [
                          'bg-indigo-600 dark:bg-indigo-400',
                          'bg-slate-500 dark:bg-slate-400',
                          'bg-slate-300 dark:bg-slate-600',
                        ];
                        return (
                          <div
                            key={cat.name}
                            style={{ width: `${Math.max(6, cat.sharePct)}%` }}
                            className={`h-full first:rounded-l-full last:rounded-r-full ${
                              colors[idx % colors.length]
                            }`}
                          />
                        );
                      })}
                    </div>
                  </div>

                  <div className="divide-y divide-slate-200/70 dark:divide-white/[0.06]">
                    {aiInsights.categoryBreakdown.map((cat, idx) => {
                      const dotColors = [
                        'bg-indigo-600 dark:bg-indigo-400',
                        'bg-slate-500 dark:bg-slate-400',
                        'bg-slate-300 dark:bg-slate-600',
                      ];
                      return (
                        <div
                          key={cat.name}
                          className="px-4 py-3 flex items-center justify-between gap-3 tactile-row"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 text-xs font-medium text-slate-900 dark:text-slate-100">
                              <span
                                className={`w-2 h-2 rounded-full shrink-0 ${
                                  dotColors[idx % dotColors.length]
                                }`}
                              />
                              <span>{cat.name}</span>
                              <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                                {cat.sharePct}%
                              </span>
                            </div>
                            <p className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-1">
                              {cat.itemCount} items · {cat.units} sold · {cat.stockUnits} on hand
                            </p>
                          </div>

                          <div className="text-right shrink-0 font-mono tabular-nums">
                            <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 block">
                              ₹{formatPrice(cat.revenue)}
                            </span>
                            <span
                              className={`text-xs font-medium block mt-0.5 ${
                                cat.profit >= 0
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {formatSignedMoney(cat.profit, true)}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Slow-Moving Inventory Docket */}
              {aiInsights.slowMovers.length > 0 && (
                <div className="rounded-3xl tactile-surface border border-slate-200/80 dark:border-white/[0.07] shadow-xs overflow-hidden">
                  <div className="px-4 py-3 border-b border-slate-200/70 dark:border-white/[0.07] flex items-center justify-between bg-slate-50/70 dark:bg-slate-950/40">
                    <span className="text-xs font-medium text-slate-900 dark:text-slate-100">
                      Slow-moving stock
                    </span>
                    <span className="text-xs font-mono tabular-nums font-medium text-amber-600 dark:text-amber-400">
                      ₹{formatPrice(aiInsights.lockedCapital)} tied up
                    </span>
                  </div>
                  <div className="divide-y divide-slate-200/70 dark:divide-white/[0.06]">
                    {aiInsights.slowMovers.map((item) => (
                      <div
                        key={item.id || item.name}
                        className="px-4 py-3 flex items-center justify-between text-xs gap-3 tactile-row"
                      >
                        <div className="min-w-0">
                          <span className="font-medium text-slate-900 dark:text-slate-100 block">
                            {item.name}
                          </span>
                          <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5 block">
                            {item.stock} on hand · {item.units30d} sold in 30d
                          </span>
                        </div>
                        <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100 font-semibold shrink-0">
                          ₹{formatPrice(item.stock * item.price)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </motion.div>
          )}

          {/* ====================================================================
              TAB 3: PATTERNS (Forecast Ledger + Weekly Bar Axis + Shift Matrix)
             ==================================================================== */}
          {aiTab === 'patterns' && (
            <motion.div
              key="ai-tab-patterns"
              initial={perfMode ? false : { opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={perfMode ? undefined : { opacity: 0, y: -4 }}
              transition={perfMode ? { duration: 0 } : { duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
              className="space-y-3 flex-1 flex flex-col transform-gpu"
            >
              {/* Paired Forecast & Average Bill Strip */}
              <div className="rounded-3xl tactile-surface border border-slate-200/80 dark:border-white/[0.07] shadow-xs overflow-hidden">
                <div className="grid grid-cols-2 divide-x divide-slate-200/70 dark:divide-white/[0.07]">
                  <div className="p-4 min-w-0">
                    <span className="text-xs text-slate-500 dark:text-slate-400 block">
                      7-day forecast
                    </span>
                    <p className="text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-1">
                      ₹{formatPrice(aiInsights.projectedNext7d)}
                    </p>
                    <p
                      className={`text-xs font-mono tabular-nums mt-1 ${
                        aiInsights.growthPct >= 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {aiInsights.growthPct >= 0
                        ? `+${aiInsights.growthPct}% vs prior 7d`
                        : `${aiInsights.growthPct}% vs prior 7d`}
                    </p>
                  </div>

                  <div className="p-4 min-w-0">
                    <span className="text-xs text-slate-500 dark:text-slate-400 block">
                      Average bill
                    </span>
                    <p className="text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-1">
                      ₹{formatPrice(aiInsights.avgOrderValue)}
                    </p>
                    <p className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-1 truncate">
                      {aiInsights.peakDayName === 'No peak day yet'
                        ? aiInsights.peakDayName
                        : `${aiInsights.peakDayName} peaks`}
                    </p>
                  </div>
                </div>
              </div>

              {/* 7-Day Traffic Rhythm Architectural Column Chart */}
              <div className="rounded-3xl tactile-surface border border-slate-200/80 dark:border-white/[0.07] shadow-xs p-4">
                <div className="flex items-center justify-between text-xs mb-4">
                  <span className="font-medium text-slate-900 dark:text-slate-100">
                    Weekly traffic rhythm
                  </span>
                  <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {aiInsights.billsLast7d} bills in 7d
                  </span>
                </div>

                <div className="relative h-28 pt-5 pb-1">
                  {/* Quiet Horizontal Grid Hairlines */}
                  <div
                    aria-hidden="true"
                    className="absolute inset-x-0 top-5 bottom-6 flex flex-col justify-between pointer-events-none"
                  >
                    <div className="border-t border-dashed border-slate-200/80 dark:border-white/[0.06]" />
                    <div className="border-t border-dashed border-slate-200/80 dark:border-white/[0.06]" />
                    <div className="border-t border-slate-200 dark:border-white/[0.1]" />
                  </div>

                  <div className="relative z-10 grid grid-cols-7 gap-2 h-full items-end">
                    {aiInsights.weekdayBreakdown.map((day) => (
                      <div
                        key={day.label}
                        className="flex flex-col items-center h-full justify-end gap-1.5"
                      >
                        <span
                          className={`text-[11px] font-mono tabular-nums leading-none ${
                            day.isPeak
                              ? 'font-medium text-indigo-600 dark:text-indigo-400'
                              : 'text-slate-400 dark:text-slate-500'
                          }`}
                        >
                          {day.count > 0 ? `${day.count}` : '–'}
                        </span>
                        <div className="w-full flex-1 flex items-end justify-center">
                          <div
                            style={{
                              height: `${day.pct}%`,
                              transition: perfMode
                                ? 'none'
                                : 'height 280ms cubic-bezier(0.22, 1, 0.36, 1)',
                            }}
                            className={`w-full max-w-5 rounded-t ${
                              day.isPeak
                                ? 'bg-indigo-600 dark:bg-indigo-400'
                                : day.total > 0
                                ? 'bg-slate-300 dark:bg-slate-600'
                                : 'bg-slate-200/70 dark:bg-slate-800/70'
                            }`}
                          />
                        </div>
                        <span
                          className={`text-xs font-mono tabular-nums leading-none ${
                            day.isPeak
                              ? 'font-medium text-indigo-600 dark:text-indigo-400'
                              : 'text-slate-500 dark:text-slate-400'
                          }`}
                        >
                          {day.label}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* 2x2 Shift Performance Ledger Matrix */}
              <div className="rounded-3xl tactile-surface border border-slate-200/80 dark:border-white/[0.07] shadow-xs overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200/70 dark:border-white/[0.07] bg-slate-50/70 dark:bg-slate-950/40 flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-900 dark:text-slate-100">
                    Shift performance
                  </span>
                  <span className="font-mono text-slate-500 dark:text-slate-400">
                    Time of day
                  </span>
                </div>

                <div className="grid grid-cols-2">
                  {aiInsights.shiftBreakdown.map((shift, idx) => (
                    <div
                      key={shift.id}
                      className={`p-4 flex flex-col justify-between space-y-3 border-slate-200/70 dark:border-white/[0.07] ${
                        idx % 2 === 0 ? 'border-r' : ''
                      } ${idx < 2 ? 'border-b' : ''} ${
                        shift.isPeak ? 'bg-indigo-50/40 dark:bg-indigo-500/[0.06]' : ''
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <span className="text-xs font-medium text-slate-900 dark:text-slate-100 block">
                            {shift.label}
                          </span>
                          <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 block mt-0.5">
                            {shift.range}
                          </span>
                        </div>
                        {shift.isPeak && (
                          <span className="text-xs font-mono text-indigo-600 dark:text-indigo-400 shrink-0">
                            Peak
                          </span>
                        )}
                      </div>

                      <div>
                        <div className="flex items-baseline justify-between font-mono tabular-nums gap-2">
                          <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                            ₹{formatPrice(shift.revenue)}
                          </span>
                          <span className="text-xs text-slate-500 dark:text-slate-400 shrink-0">
                            {shift.bills} bills
                          </span>
                        </div>
                        <div className="w-full h-1 rounded-full bg-slate-100 dark:bg-slate-800 mt-2 overflow-hidden">
                          <div
                            style={{
                              width: `${shift.pct}%`,
                              transition: perfMode
                                ? 'none'
                                : 'width 280ms cubic-bezier(0.22, 1, 0.36, 1)',
                            }}
                            className={`h-full rounded-full ${
                              shift.isPeak
                                ? 'bg-indigo-600 dark:bg-indigo-400'
                                : 'bg-slate-400 dark:bg-slate-600'
                            }`}
                          />
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Frequently Co-Purchased Basket Pairs */}
              {aiInsights.combos.length > 0 && (
                <div className="rounded-3xl tactile-surface border border-slate-200/80 dark:border-white/[0.07] shadow-xs overflow-hidden">
                  <div className="px-4 py-3 border-b border-slate-200/70 dark:border-white/[0.07] flex items-center justify-between bg-slate-50/70 dark:bg-slate-950/40">
                    <h3 className="text-xs font-medium text-slate-900 dark:text-slate-100">
                      Bought together
                    </h3>
                    <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
                      Combined price
                    </span>
                  </div>
                  <div className="divide-y divide-slate-200/70 dark:divide-white/[0.06]">
                    {aiInsights.combos.map((combo, idx) => (
                      <div
                        key={idx}
                        className="px-4 py-3 flex items-center justify-between gap-3 text-xs tactile-row"
                      >
                        <div className="min-w-0">
                          <p className="font-medium text-slate-900 dark:text-slate-100">
                            {combo.title}
                          </p>
                          <p className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5">
                            {combo.frequencyLabel}
                          </p>
                        </div>
                        <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100 shrink-0">
                          ₹{formatPrice(combo.regularPrice)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </motion.div>
          )}

          {/* ====================================================================
              TAB 4: ASK AI (Catalog-Grounded Live Store Advisor)
             ==================================================================== */}
          {aiTab === 'advisor' && (
            <motion.div
              key="ai-tab-advisor"
              initial={perfMode ? false : { opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={perfMode ? undefined : { opacity: 0, y: -4 }}
              transition={perfMode ? { duration: 0 } : { duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
              className="space-y-3 flex-1 flex flex-col transform-gpu"
            >
              <div className="rounded-3xl tactile-surface border border-slate-200/80 dark:border-white/[0.07] shadow-xs p-3 space-y-3 flex-1 flex flex-col justify-between">
                {/* 2x2 Quick Prompts Grid */}
                <div className="grid grid-cols-2 gap-2">
                  {[
                    {
                      idx: '01',
                      title: 'What to buy next',
                      sub: '14-day restock plan',
                      prompt:
                        'Looking strictly at my existing products list and their stock and sales velocity, which of my products should I buy next and in what quantities?',
                    },
                    {
                      idx: '02',
                      title: 'Top profit makers',
                      sub: 'Leaders & slow stock',
                      prompt:
                        'Analyze my existing products and tell me which ones bring the most revenue and which ones are moving slowly.',
                    },
                    {
                      idx: '03',
                      title: 'Grow daily sales',
                      sub: 'Basket & shift tactics',
                      prompt:
                        'Based on my recent bills and existing products, give me 3 practical tips to increase my daily sales and average bill value.',
                    },
                    {
                      idx: '04',
                      title: 'Cost & net margin',
                      sub: 'Revenue vs outlays',
                      prompt:
                        'Audit my sales revenue vs recorded expenses and tell me how my net profit margin looks.',
                    },
                  ].map((q) => {
                    const isSelected = activePromptLabel === q.title;
                    return (
                      <button
                        key={q.title}
                        type="button"
                        disabled={aiLoading}
                        onClick={() => runAiAdvisorQuery(q.prompt, q.title)}
                        className={`p-3 rounded-xl text-left border transition-[transform,background-color,border-color,color] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.98] cursor-pointer flex flex-col justify-between min-h-20 ${
                          isSelected
                            ? 'bg-indigo-50/90 dark:bg-indigo-500/15 border-indigo-500/45 text-slate-900 dark:text-slate-100'
                            : 'bg-slate-50/80 dark:bg-slate-900/50 hover:bg-slate-100/90 dark:hover:bg-slate-800/70 text-slate-900 dark:text-slate-100 border-slate-200/70 dark:border-white/[0.06]'
                        }`}
                      >
                        <div className="flex items-center justify-between w-full">
                          <span
                            className={`text-xs font-mono tabular-nums ${
                              isSelected
                                ? 'text-indigo-600 dark:text-indigo-400 font-medium'
                                : 'text-slate-400 dark:text-slate-500'
                            }`}
                          >
                            {q.idx}
                          </span>
                          <ArrowUpRight
                            size={14}
                            strokeWidth={1.75}
                            className={
                              isSelected
                                ? 'text-indigo-600 dark:text-indigo-400'
                                : 'text-slate-400 dark:text-slate-500'
                            }
                          />
                        </div>
                        <div className="mt-2">
                          <p className="text-xs font-medium leading-snug">{q.title}</p>
                          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                            {q.sub}
                          </p>
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Live AI Briefing Output Card */}
                {(aiLoading || aiResponse) && (
                  <div className="rounded-xl bg-slate-50/90 dark:bg-slate-950/60 border border-slate-200/70 dark:border-white/[0.07] overflow-hidden">
                    <div className="px-3 py-2 border-b border-slate-200/70 dark:border-white/[0.07] flex items-center justify-between gap-2 bg-white/70 dark:bg-slate-900/50">
                      <div className="flex items-center gap-2 min-w-0">
                        {aiLoading ? (
                          <RefreshCw
                            size={14}
                            strokeWidth={1.75}
                            className="animate-spin text-indigo-600 dark:text-indigo-400 shrink-0"
                          />
                        ) : (
                          <span className="w-2 h-2 rounded-full bg-indigo-600 dark:bg-indigo-400 shrink-0" />
                        )}
                        <span className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                          {activePromptLabel || 'Store analysis'}
                        </span>
                      </div>

                      {!aiLoading && aiResponse && (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={handleCopyAiAdvice}
                            className="h-7 px-2 rounded-md text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 flex items-center gap-1 transition-colors duration-150 cursor-pointer"
                          >
                            {copiedAiAdvice ? (
                              <Check size={12} strokeWidth={1.75} />
                            ) : (
                              <Copy size={12} strokeWidth={1.75} />
                            )}
                            <span>{copiedAiAdvice ? 'Copied' : 'Copy'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setAiResponse('');
                              setActivePromptLabel('');
                            }}
                            aria-label="Reset analysis"
                            className="w-7 h-7 rounded-md text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-200/60 dark:hover:bg-slate-800 flex items-center justify-center transition-colors duration-150 cursor-pointer"
                          >
                            <RotateCcw size={12} strokeWidth={1.75} />
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="p-3 max-h-64 overflow-y-auto space-y-2 text-xs text-slate-700 dark:text-slate-200 leading-5">
                      {aiLoading && !aiResponse ? (
                        <div className="flex items-center gap-2 text-slate-600 dark:text-slate-300 py-3">
                          <RefreshCw size={14} strokeWidth={1.75} className="animate-spin shrink-0" />
                          <span>Checking catalog stock cover and bill velocity</span>
                        </div>
                      ) : (
                        formattedAiLines.map((line, i) => {
                          const isBullet =
                            line.startsWith('•') || line.startsWith('-') || line.startsWith('*');
                          const cleanText = isBullet ? line.replace(/^[•\-*]\s*/, '') : line;
                          return isBullet ? (
                            <div key={i} className="flex items-start gap-2 pl-1">
                              <span className="text-slate-400 dark:text-slate-500 select-none">
                                ·
                              </span>
                              <span className="flex-1">{cleanText}</span>
                            </div>
                          ) : (
                            <p
                              key={i}
                              className={
                                line.endsWith(':')
                                  ? 'font-semibold text-slate-900 dark:text-slate-100 pt-2 first:pt-0'
                                  : ''
                              }
                            >
                              {cleanText}
                            </p>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}

                {/* Custom Query Command Input */}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!aiPrompt.trim()) return;
                    const q = aiPrompt;
                    setAiPrompt('');
                    runAiAdvisorQuery(q, q);
                  }}
                  className="flex items-center gap-2"
                >
                  <input
                    type="text"
                    value={aiPrompt}
                    onChange={(e) => setAiPrompt(e.target.value)}
                    placeholder="Ask about products, stock, or bills"
                    className="flex-1 h-11 px-3 rounded-xl text-xs bg-slate-50 dark:bg-slate-900/90 border border-slate-200/80 dark:border-white/[0.08] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-indigo-500 dark:focus:border-indigo-400 transition-colors duration-150"
                  />
                  <button
                    type="submit"
                    disabled={!aiPrompt.trim() || aiLoading}
                    aria-label="Send question"
                    className="w-11 h-11 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white flex items-center justify-center shrink-0 active:scale-[0.98] transition-[transform,background-color,opacity] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] cursor-pointer"
                  >
                    <Send size={14} strokeWidth={1.75} />
                  </button>
                </form>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </section>

      {/* ========================================================================
          END-OF-DAY SHIFT CLOSING SUMMARY (Z-REPORT) MODAL
         ======================================================================== */}
      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {isZReportOpen && (
              <div
                key="z-report-modal"
                className="fixed inset-0 z-[1000] flex items-end sm:items-center justify-center p-0 sm:p-4"
              >
                <motion.div
                  initial={perfMode ? false : { opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={perfMode ? undefined : { opacity: 0 }}
                  transition={perfMode ? { duration: 0 } : Z_REPORT_BACKDROP_TRANSITION}
                  onClick={() => setIsZReportOpen(false)}
                  className="absolute inset-0 bg-slate-950/70 backdrop-blur-md transform-gpu"
                />
                <motion.div
                  drag={perfMode ? false : 'y'}
                  dragControls={zReportDragControls}
                  dragListener={false}
                  dragConstraints={{ top: 0, bottom: 0 }}
                  dragElastic={{ top: 0.08, bottom: 0.85 }}
                  dragTransition={{ bounceStiffness: 420, bounceDamping: 36 }}
                  onDrag={(_, info) => {
                    if (shouldTriggerSheetUpwardDragShake(info.offset.y, zReportHandleShake)) {
                      setZReportHandleShake(true);
                      triggerHaptic('medium');
                      setTimeout(() => setZReportHandleShake(false), 800);
                    }
                  }}
                  onDragEnd={(_, info) => {
                    if (info.offset.y > 72 || (info.offset.y > 28 && info.velocity.y > 320)) {
                      triggerHaptic('medium');
                      setIsZReportOpen(false);
                    }
                  }}
                  variants={perfMode ? undefined : Z_REPORT_SHEET_VARIANTS}
                  initial={perfMode ? false : 'hidden'}
                  animate={perfMode ? undefined : 'visible'}
                  exit={perfMode ? undefined : 'exit'}
                  onClick={(e) => e.stopPropagation()}
                  className="relative z-10 w-full max-w-lg max-h-[92dvh] sm:max-h-[88vh] bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl border border-slate-200/80 dark:border-slate-800/90 shadow-2xl flex flex-col overflow-visible transform-gpu will-change-transform"
                >
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute top-[calc(100%-2px)] inset-x-[-1px] h-[100dvh] bg-white dark:bg-slate-900 border-x border-slate-200/80 dark:border-slate-800/90 sm:hidden"
                  />
                  {/* Top Header & Date Selector (with GPU-accelerated Slide-Down & Upward-Shake Drag Area) */}
                  <div className="px-4 sm:px-5 pt-2.5 pb-3.5 bg-white dark:bg-slate-900 rounded-t-3xl border-b border-slate-200/70 dark:border-slate-800/80 space-y-3 shrink-0">
                    <div
                      onPointerDown={(e) => !perfMode && zReportDragControls.start(e)}
                      className="cursor-grab active:cursor-grabbing touch-none select-none space-y-2.5 -mx-4 sm:-mx-5 -mt-2.5 px-4 sm:px-5 pt-2.5"
                    >
                      {/* Drag Pill */}
                      <div className="w-full pt-1 pb-0.5 flex items-center justify-center">
                        <motion.div
                          animate={zReportHandleShake ? SHEET_HANDLE_SHAKE_KEYFRAMES : {}}
                          transition={{ duration: 0.4 }}
                          className="w-11 h-1.5 bg-slate-300 dark:bg-slate-700 rounded-full"
                        />
                      </div>

                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="w-10 h-10 rounded-2xl bg-indigo-500/10 dark:bg-indigo-500/15 border border-indigo-500/20 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
                            <FileText size={18} />
                          </div>
                          <div className="min-w-0">
                            <h2 className="text-lg font-extrabold tracking-tight text-slate-900 dark:text-white truncate">
                              Daily <span className="text-indigo-600 dark:text-indigo-400">Z-Report</span>
                            </h2>
                            <p className="text-xs font-medium text-slate-500 dark:text-slate-400 truncate mt-0.5">
                              {zReportData.dateLabel}
                              {zReportData.completedBillsCount > 0
                                ? ` · ${zReportData.firstBillTime} – ${zReportData.lastBillTime}`
                                : ' · No bills yet'}
                            </p>
                          </div>
                        </div>

                        <button
                          type="button"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={() => setIsZReportOpen(false)}
                          aria-label="Close Z-Report"
                          className="w-9 h-9 shrink-0 aspect-square rounded-full bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 flex items-center justify-center hover:bg-slate-200 dark:hover:bg-slate-700 hover:text-slate-900 dark:hover:text-white transition-colors cursor-pointer"
                        >
                          <X size={16} />
                        </button>
                      </div>
                    </div>

                {/* Simple Date Switcher */}
                <div className="space-y-2">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => stepZReportDate(1)}
                      disabled={
                        zReportDatePreset === 'today' ||
                        zReportData.targetIsoDate === getAppBusinessIsoDate()
                      }
                      aria-label="Next day"
                      className="w-9 h-9 shrink-0 aspect-square rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-35 disabled:pointer-events-none text-slate-700 dark:text-slate-200 font-bold text-sm flex items-center justify-center active:scale-95 transition-all cursor-pointer"
                    >
                      ‹
                    </button>

                    <div
                      onTouchStart={(e) => {
                        const touch = e.touches[0];
                        if (!touch) return;
                        const rect = e.currentTarget.getBoundingClientRect();
                        if (rect.width <= 0) return;
                        const presets = ['today', 'yesterday', 'custom'] as const;
                        const relX = Math.max(0, Math.min(rect.width - 1, touch.clientX - rect.left));
                        const idx = Math.min(presets.length - 1, Math.max(0, Math.floor((relX / rect.width) * presets.length)));
                        const next = presets[idx];
                        if (next && next !== zReportDatePreset) {
                          triggerHaptic('selection');
                          setZReportDatePreset(next);
                        }
                      }}
                      onTouchMove={(e) => {
                        const touch = e.touches[0];
                        if (!touch) return;
                        const rect = e.currentTarget.getBoundingClientRect();
                        if (rect.width <= 0) return;
                        const presets = ['today', 'yesterday', 'custom'] as const;
                        const relX = Math.max(0, Math.min(rect.width - 1, touch.clientX - rect.left));
                        const idx = Math.min(presets.length - 1, Math.max(0, Math.floor((relX / rect.width) * presets.length)));
                        const next = presets[idx];
                        if (next && next !== zReportDatePreset) {
                          triggerHaptic('selection');
                          setZReportDatePreset(next);
                        }
                      }}
                      onPointerMove={(e) => {
                        if (e.buttons !== 1) return;
                        const rect = e.currentTarget.getBoundingClientRect();
                        if (rect.width <= 0) return;
                        const presets = ['today', 'yesterday', 'custom'] as const;
                        const relX = Math.max(0, Math.min(rect.width - 1, e.clientX - rect.left));
                        const idx = Math.min(presets.length - 1, Math.max(0, Math.floor((relX / rect.width) * presets.length)));
                        const next = presets[idx];
                        if (next && next !== zReportDatePreset) {
                          triggerHaptic('selection');
                          setZReportDatePreset(next);
                        }
                      }}
                      className="relative grid grid-cols-3 p-1 rounded-xl bg-slate-100 dark:bg-slate-800/90 flex-1 select-none touch-pan-y isolate"
                    >
                      <div
                        aria-hidden="true"
                        style={{
                          width: 'calc((100% - 8px) / 3)',
                          transform: `translate3d(${
                            (['today', 'yesterday', 'custom'] as const).indexOf(zReportDatePreset) * 100
                          }%, 0, 0)`,
                          transition: perfMode ? 'none' : 'transform 260ms cubic-bezier(0.22, 1, 0.36, 1)',
                        }}
                        className="absolute top-1 bottom-1 left-1 bg-indigo-600 rounded-lg shadow-xs pointer-events-none will-change-transform"
                      />
                      {(
                        [
                          { id: 'today', label: 'Today' },
                          { id: 'yesterday', label: 'Yesterday' },
                          { id: 'custom', label: 'Pick Date' },
                        ] as const
                      ).map((preset) => {
                        const active = zReportDatePreset === preset.id;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() => {
                              if (zReportDatePreset === preset.id) return;
                              triggerHaptic('selection');
                              setZReportDatePreset(preset.id);
                            }}
                            className={`relative z-10 h-7 rounded-lg text-[11px] font-bold transition-colors whitespace-nowrap cursor-pointer ${
                              active
                                ? 'text-white'
                                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                            }`}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>

                    <button
                      type="button"
                      onClick={() => stepZReportDate(-1)}
                      aria-label="Previous day"
                      className="w-9 h-9 shrink-0 aspect-square rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold text-sm flex items-center justify-center active:scale-95 transition-all cursor-pointer"
                    >
                      ›
                    </button>
                  </div>

                  {zReportDatePreset === 'custom' && (
                    <div className="flex items-center justify-between gap-3 px-3.5 py-2 rounded-xl bg-slate-100/80 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700/80">
                      <span className="text-xs font-bold text-slate-600 dark:text-slate-300">
                        Select Report Date
                      </span>
                      <input
                        type="date"
                        max={getAppBusinessIsoDate()}
                        value={zReportCustomDate}
                        onChange={(e) => {
                          const todayIso = getAppBusinessIsoDate();
                          const nextVal = e.target.value;
                          setZReportCustomDate(nextVal && nextVal > todayIso ? todayIso : nextVal);
                        }}
                        className="h-8 px-2.5 rounded-lg text-xs font-mono tabular-nums font-bold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white focus:outline-none focus:border-indigo-500"
                      />
                    </div>
                  )}
                </div>
              </div>

              {/* Scrollable Report Content */}
              <div className="p-4 sm:p-5 overflow-y-auto overscroll-contain space-y-4 flex-1 bg-slate-50/70 dark:bg-slate-950/60">
                {/* 1. Hero Cards: Final Profit & Cash in Drawer */}
                <div className="grid grid-cols-2 gap-3">
                  {/* Final Profit / Loss Card */}
                  <div
                    className={`p-4 rounded-2xl border ${
                      zReportData.netShiftProfit >= 0
                        ? 'bg-emerald-500/[0.08] dark:bg-emerald-500/[0.12] border-emerald-500/25'
                        : 'bg-rose-500/[0.08] dark:bg-rose-500/[0.12] border-rose-500/25'
                    }`}
                  >
                    <span
                      className={`text-[11px] font-bold uppercase tracking-wider block ${
                        zReportData.netShiftProfit >= 0
                          ? 'text-emerald-700 dark:text-emerald-300'
                          : 'text-rose-700 dark:text-rose-300'
                      }`}
                    >
                      {zReportData.netShiftProfit >= 0 ? 'Final Profit' : 'Net Loss'}
                    </span>
                    <p
                      className={`text-2xl sm:text-[26px] font-black font-mono tabular-nums tracking-tight mt-1 truncate ${
                        zReportData.netShiftProfit > 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : zReportData.netShiftProfit < 0
                          ? 'text-rose-600 dark:text-rose-400'
                          : 'text-slate-900 dark:text-white'
                      }`}
                    >
                      {formatSignedMoney(zReportData.netShiftProfit, true)}
                    </p>
                    <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mt-1 block truncate">
                      After buy price &amp; costs
                    </span>
                  </div>

                  {/* Cash in Drawer Card */}
                  <div className="p-4 rounded-2xl bg-indigo-500/[0.08] dark:bg-indigo-500/[0.12] border border-indigo-500/25">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-700 dark:text-indigo-300 block">
                      Cash in Drawer
                    </span>
                    <p className="text-2xl sm:text-[26px] font-black font-mono tabular-nums tracking-tight text-slate-900 dark:text-white mt-1 truncate">
                      ₹{formatPrice(zReportData.expectedCashInDrawer)}
                    </p>
                    <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mt-1 block truncate">
                      {zReportData.dayOtherCosts > 0
                        ? `Sales minus ₹${formatPrice(zReportData.dayOtherCosts)} costs`
                        : 'Total cash from sales'}
                    </span>
                  </div>
                </div>

                {/* 2. Quick 4-Stat Overview Strip */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <div className="p-3 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800/90">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500 block">
                      Total Sales
                    </span>
                    <span className="text-sm font-black font-mono tabular-nums text-slate-900 dark:text-white mt-0.5 block truncate">
                      ₹{formatPrice(zReportData.grossSales)}
                    </span>
                  </div>

                  <div className="p-3 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800/90">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500 block">
                      Bills Done
                    </span>
                    <span className="text-sm font-black font-mono tabular-nums text-slate-900 dark:text-white mt-0.5 block truncate">
                      {zReportData.completedBillsCount}{' '}
                      <span className="text-xs font-semibold text-slate-400 dark:text-slate-500">
                        {zReportData.completedBillsCount === 1 ? 'bill' : 'bills'}
                      </span>
                    </span>
                  </div>

                  <div className="p-3 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800/90">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500 block">
                      Items Sold
                    </span>
                    <span className="text-sm font-black font-mono tabular-nums text-slate-900 dark:text-white mt-0.5 block truncate">
                      {zReportData.totalUnitsSold}{' '}
                      <span className="text-xs font-semibold text-slate-400 dark:text-slate-500">
                        {zReportData.totalUnitsSold === 1 ? 'item' : 'items'}
                      </span>
                    </span>
                  </div>

                  <div className="p-3 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800/90">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500 block">
                      Avg Bill
                    </span>
                    <span className="text-sm font-black font-mono tabular-nums text-slate-900 dark:text-white mt-0.5 block truncate">
                      ₹{formatPrice(zReportData.avgBillValue)}
                    </span>
                  </div>
                </div>

                {/* 3. Simple Profit Calculation Card */}
                <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800/90 overflow-hidden">
                  <div className="px-4 py-2.5 bg-slate-50 dark:bg-slate-800/50 border-b border-slate-200/70 dark:border-slate-800 flex items-center justify-between">
                    <span className="text-xs font-extrabold text-slate-800 dark:text-slate-200">
                      Simple Profit Breakdown
                    </span>
                    <span className="text-[11px] font-mono tabular-nums font-bold text-indigo-600 dark:text-indigo-400">
                      {zReportData.grossMarginPctDay}% Margin
                    </span>
                  </div>

                  <div className="p-4 space-y-2.5 text-xs">
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-slate-600 dark:text-slate-300 font-medium">
                        Total Bill Sales{' '}
                        <span className="text-slate-400 dark:text-slate-500">
                          ({zReportData.completedBillsCount} paid)
                        </span>
                      </span>
                      <span className="font-mono tabular-nums font-bold text-slate-900 dark:text-white">
                        ₹{formatPrice(zReportData.grossSales)}
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-3">
                      <span className="text-slate-600 dark:text-slate-300 font-medium">
                        Item Buy Price{' '}
                        <span className="text-slate-400 dark:text-slate-500">
                          ({zReportData.totalUnitsSold} items)
                        </span>
                      </span>
                      <span className="font-mono tabular-nums font-semibold text-slate-600 dark:text-slate-400">
                        {zReportData.shiftCogs > 0 ? `-₹${formatPrice(zReportData.shiftCogs)}` : '₹0'}
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-3">
                      <span className="text-slate-600 dark:text-slate-300 font-medium">
                        Shop Expenses{' '}
                        <span className="text-slate-400 dark:text-slate-500">
                          ({zReportData.dayOutlayItems.length} entries)
                        </span>
                      </span>
                      <span
                        className={`font-mono tabular-nums font-semibold ${
                          zReportData.dayOtherCosts > 0
                            ? 'text-rose-600 dark:text-rose-400'
                            : 'text-slate-400 dark:text-slate-500'
                        }`}
                      >
                        {zReportData.dayOtherCosts > 0
                          ? `-₹${formatPrice(zReportData.dayOtherCosts)}`
                          : '₹0'}
                      </span>
                    </div>

                    {zReportData.totalDiscount > 0 && (
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-slate-600 dark:text-slate-300 font-medium">
                          Discounts Given
                        </span>
                        <span className="font-mono tabular-nums font-semibold text-amber-600 dark:text-amber-400">
                          -₹{formatPrice(zReportData.totalDiscount)}
                        </span>
                      </div>
                    )}

                    <div className="pt-2.5 border-t border-slate-200/80 dark:border-slate-800 flex items-center justify-between gap-3">
                      <span className="font-extrabold text-slate-900 dark:text-white text-[13px]">
                        {zReportData.netShiftProfit >= 0 ? 'Final Profit in Hand' : 'Total Net Loss'}
                      </span>
                      <span
                        className={`font-mono tabular-nums text-sm font-black ${
                          zReportData.netShiftProfit > 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : zReportData.netShiftProfit < 0
                            ? 'text-rose-600 dark:text-rose-400'
                            : 'text-slate-900 dark:text-white'
                        }`}
                      >
                        {formatSignedMoney(zReportData.netShiftProfit, true)}
                      </span>
                    </div>
                  </div>

                  {/* Pending Udhar / Held Bills Notice */}
                  {(zReportData.udharBillsCount > 0 || zReportData.heldBillsCount > 0) && (
                    <div className="grid grid-cols-2 divide-x divide-slate-200/80 dark:divide-slate-800 border-t border-slate-200/80 dark:border-slate-800 bg-amber-50/50 dark:bg-amber-500/[0.06]">
                      <div className="px-4 py-2.5 flex items-center justify-between gap-2">
                        <div>
                          <span className="text-[10px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-400 block">
                            Unpaid Udhar
                          </span>
                          <span className="text-[11px] text-slate-500 dark:text-slate-400">
                            {zReportData.udharBillsCount} {zReportData.udharBillsCount === 1 ? 'bill' : 'bills'}
                          </span>
                        </div>
                        <span className="font-mono tabular-nums text-xs font-extrabold text-amber-600 dark:text-amber-400">
                          ₹{formatPrice(zReportData.udharBillsTotal)}
                        </span>
                      </div>

                      <div className="px-4 py-2.5 flex items-center justify-between gap-2">
                        <div>
                          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 block">
                            On Hold
                          </span>
                          <span className="text-[11px] text-slate-500 dark:text-slate-400">
                            {zReportData.heldBillsCount} {zReportData.heldBillsCount === 1 ? 'bill' : 'bills'}
                          </span>
                        </div>
                        <span className="font-mono tabular-nums text-xs font-extrabold text-slate-700 dark:text-slate-300">
                          ₹{formatPrice(zReportData.heldBillsTotal)}
                        </span>
                      </div>
                    </div>
                  )}
                </div>

                {/* 4. Simple Details Switcher (Items Sold / Staff / Expenses) */}
                <div className="space-y-2.5">
                  <div
                    onTouchStart={(e) => {
                      const touch = e.touches[0];
                      if (!touch) return;
                      const rect = e.currentTarget.getBoundingClientRect();
                      if (rect.width <= 0) return;
                      const tabs = ['items', 'cashiers', 'outlays'] as const;
                      const relX = Math.max(0, Math.min(rect.width - 1, touch.clientX - rect.left));
                      const idx = Math.min(tabs.length - 1, Math.max(0, Math.floor((relX / rect.width) * tabs.length)));
                      const next = tabs[idx];
                      if (next && next !== zReportSectionTab) {
                        triggerHaptic('selection');
                        setZReportSectionTab(next);
                      }
                    }}
                    onTouchMove={(e) => {
                      const touch = e.touches[0];
                      if (!touch) return;
                      const rect = e.currentTarget.getBoundingClientRect();
                      if (rect.width <= 0) return;
                      const tabs = ['items', 'cashiers', 'outlays'] as const;
                      const relX = Math.max(0, Math.min(rect.width - 1, touch.clientX - rect.left));
                      const idx = Math.min(tabs.length - 1, Math.max(0, Math.floor((relX / rect.width) * tabs.length)));
                      const next = tabs[idx];
                      if (next && next !== zReportSectionTab) {
                        triggerHaptic('selection');
                        setZReportSectionTab(next);
                      }
                    }}
                    onPointerMove={(e) => {
                      if (e.buttons !== 1) return;
                      const rect = e.currentTarget.getBoundingClientRect();
                      if (rect.width <= 0) return;
                      const tabs = ['items', 'cashiers', 'outlays'] as const;
                      const relX = Math.max(0, Math.min(rect.width - 1, e.clientX - rect.left));
                      const idx = Math.min(tabs.length - 1, Math.max(0, Math.floor((relX / rect.width) * tabs.length)));
                      const next = tabs[idx];
                      if (next && next !== zReportSectionTab) {
                        triggerHaptic('selection');
                        setZReportSectionTab(next);
                      }
                    }}
                    className="relative grid grid-cols-3 p-1 rounded-xl bg-slate-200/75 dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 select-none touch-pan-y isolate"
                  >
                    <div
                      aria-hidden="true"
                      style={{
                        width: 'calc((100% - 8px) / 3)',
                        transform: `translate3d(${
                          (['items', 'cashiers', 'outlays'] as const).indexOf(zReportSectionTab) * 100
                        }%, 0, 0)`,
                        transition: 'transform 260ms cubic-bezier(0.22, 1, 0.36, 1)',
                      }}
                      className="absolute top-1 bottom-1 left-1 bg-indigo-600 rounded-lg shadow-xs pointer-events-none will-change-transform"
                    />
                    {(
                      [
                        {
                          id: 'items',
                          label: `Items Sold (${zReportData.soldItems.length})`,
                        },
                        {
                          id: 'cashiers',
                          label: `Staff (${zReportData.cashiers.length})`,
                        },
                        {
                          id: 'outlays',
                          label: `Expenses (${zReportData.dayOutlayItems.length})`,
                        },
                      ] as const
                    ).map((tab) => {
                      const active = zReportSectionTab === tab.id;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => {
                            if (zReportSectionTab === tab.id) return;
                            triggerHaptic('selection');
                            setZReportSectionTab(tab.id);
                          }}
                          className={`relative z-10 h-8 rounded-lg text-[11px] font-bold transition-colors whitespace-nowrap cursor-pointer ${
                            active
                              ? 'text-white'
                              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                          }`}
                        >
                          {tab.label}
                        </button>
                      );
                    })}
                  </div>

                  {/* TAB A: ITEMS SOLD */}
                  {zReportSectionTab === 'items' && (
                    <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800/90 overflow-hidden">
                      {zReportData.soldItems.length === 0 ? (
                        <div className="py-9 px-4 text-center">
                          <p className="text-xs font-bold text-slate-700 dark:text-slate-300">
                            No items sold on {zReportData.dateLabel}
                          </p>
                          <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-1">
                            Paid bills for this day will show up here automatically.
                          </p>
                        </div>
                      ) : (
                        <>
                          <div className="divide-y divide-slate-100 dark:divide-slate-800/70">
                            {(showAllZItems
                              ? zReportData.soldItems
                              : zReportData.soldItems.slice(0, 8)
                            ).map((it, i) => (
                              <div
                                key={`${it.name}-${i}`}
                                className="px-4 py-3 flex items-center justify-between gap-3 text-xs"
                              >
                                <div className="flex items-center gap-3 min-w-0">
                                  <span className="w-8 h-8 rounded-xl bg-indigo-500/10 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 font-mono tabular-nums font-extrabold text-[11px] flex items-center justify-center shrink-0">
                                    {it.qty}×
                                  </span>
                                  <div className="min-w-0">
                                    <p className="font-bold text-slate-900 dark:text-white truncate">
                                      {it.name}
                                    </p>
                                    <p className="text-[11px] font-mono tabular-nums text-slate-400 dark:text-slate-500 truncate mt-0.5">
                                      Sell ₹{formatPrice(it.unitSellPrice)} ·{' '}
                                      {it.unitBuyCost > 0
                                        ? `Buy ₹${formatPrice(it.unitBuyCost)}`
                                        : 'No buy price'}
                                    </p>
                                  </div>
                                </div>

                                <div className="text-right font-mono tabular-nums whitespace-nowrap shrink-0">
                                  <p className="font-extrabold text-slate-900 dark:text-white">
                                    ₹{formatPrice(it.revenue)}
                                  </p>
                                  <p
                                    className={`text-[11px] font-bold mt-0.5 ${
                                      it.unitBuyCost <= 0
                                        ? 'text-slate-400 dark:text-slate-500'
                                        : it.profit >= 0
                                        ? 'text-emerald-600 dark:text-emerald-400'
                                        : 'text-rose-600 dark:text-rose-400'
                                    }`}
                                  >
                                    {it.unitBuyCost > 0
                                      ? `${formatSignedMoney(it.profit, true)} profit`
                                      : '₹0 profit'}
                                  </p>
                                </div>
                              </div>
                            ))}
                          </div>

                          {zReportData.soldItems.length > 8 && (
                            <button
                              type="button"
                              onClick={() => {
                                triggerHaptic('selection');
                                setShowAllZItems((prev) => !prev);
                              }}
                              className="w-full py-2.5 text-center text-xs font-bold text-indigo-600 dark:text-indigo-400 bg-slate-50/80 dark:bg-slate-800/40 hover:bg-slate-100 dark:hover:bg-slate-800 border-t border-slate-200/70 dark:border-slate-800 transition-colors cursor-pointer"
                            >
                              {showAllZItems
                                ? 'Show Top 8 Items'
                                : `View All ${zReportData.soldItems.length} Items`}
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  )}

                  {/* TAB B: STAFF / CASHIERS */}
                  {zReportSectionTab === 'cashiers' && (
                    <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800/90 overflow-hidden">
                      {zReportData.cashiers.length === 0 ? (
                        <div className="py-9 px-4 text-center">
                          <p className="text-xs font-bold text-slate-700 dark:text-slate-300">
                            No staff bills recorded on {zReportData.dateLabel}
                          </p>
                        </div>
                      ) : (
                        <div className="divide-y divide-slate-100 dark:divide-slate-800/70">
                          {zReportData.cashiers.map((c) => (
                            <div
                              key={c.name}
                              className="px-4 py-3 flex items-center justify-between gap-3 text-xs"
                            >
                              <div className="flex items-center gap-3 min-w-0">
                                <span className="w-8 h-8 rounded-full bg-indigo-500/10 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 font-bold text-xs flex items-center justify-center shrink-0">
                                  {c.name.slice(0, 1).toUpperCase()}
                                </span>
                                <div className="min-w-0">
                                  <p className="font-bold text-slate-900 dark:text-white truncate">
                                    {c.name}
                                  </p>
                                  <p className="text-[11px] font-mono tabular-nums text-slate-400 dark:text-slate-500 mt-0.5">
                                    {c.bills} {c.bills === 1 ? 'bill' : 'bills'} completed
                                  </p>
                                </div>
                              </div>

                              <div className="text-right font-mono tabular-nums whitespace-nowrap shrink-0">
                                <p className="font-extrabold text-slate-900 dark:text-white">
                                  ₹{formatPrice(c.sales)}
                                </p>
                                <p
                                  className={`text-[11px] font-bold mt-0.5 ${
                                    c.profit >= 0
                                      ? 'text-emerald-600 dark:text-emerald-400'
                                      : 'text-rose-600 dark:text-rose-400'
                                  }`}
                                >
                                  {formatSignedMoney(c.profit, true)} profit
                                </p>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* TAB C: SHOP EXPENSES */}
                  {zReportSectionTab === 'outlays' && (
                    <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800/90 overflow-hidden">
                      {zReportData.dayOutlayItems.length === 0 ? (
                        <div className="py-9 px-4 text-center">
                          <p className="text-xs font-bold text-slate-700 dark:text-slate-300">
                            No shop expenses on {zReportData.dateLabel}
                          </p>
                          <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-1">
                            Any expense added in Other Costs (up to 12:00 AM) is subtracted here.
                          </p>
                        </div>
                      ) : (
                        <div className="divide-y divide-slate-100 dark:divide-slate-800/70">
                          {zReportData.dayOutlayItems.map((exp) => (
                            <div
                              key={exp.id}
                              className="px-4 py-3 flex items-center justify-between gap-3 text-xs"
                            >
                              <div className="min-w-0">
                                <p className="font-bold text-slate-900 dark:text-white truncate">
                                  {exp.title}
                                </p>
                                <p className="text-[11px] font-mono tabular-nums text-slate-400 dark:text-slate-500 mt-0.5 capitalize">
                                  {exp.category} · {exp.time}
                                </p>
                              </div>
                              <span className="font-mono tabular-nums font-extrabold text-rose-600 dark:text-rose-400 shrink-0">
                                -₹{formatPrice(exp.amount)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Sticky Bottom Action Bar */}
              <div className="px-4 sm:px-5 py-3.5 border-t border-slate-200/70 dark:border-slate-800/80 bg-white/95 dark:bg-slate-900/95 sm:rounded-b-3xl space-y-2.5 shrink-0">
                {zReportPrinterAlert && !printerState.connected && (
                  <div className="p-3 rounded-2xl bg-amber-500/10 dark:bg-amber-500/15 border border-amber-500/30 flex items-center justify-between gap-2.5">
                    <div className="flex items-center gap-2 min-w-0">
                      <AlertTriangle size={15} className="text-amber-500 shrink-0" />
                      <div className="min-w-0">
                        <p className="text-xs font-extrabold text-slate-900 dark:text-white leading-tight">
                          No Printer Connected
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                          {printerState.error || 'Connect a Bluetooth or USB thermal printer first.'}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={printerState.connecting}
                        onClick={async () => {
                          triggerHaptic('medium');
                          const connected = await connectRealPrinter();
                          if (connected) {
                            setZReportPrinterAlert(false);
                            triggerHaptic('success');
                            void handlePrintZReport();
                          } else {
                            triggerHaptic('error');
                          }
                        }}
                        className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap"
                      >
                        {printerState.connecting ? 'Pairing...' : 'Pair Printer'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setZReportPrinterAlert(false)}
                        aria-label="Dismiss printer notice"
                        className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition-colors cursor-pointer"
                      >
                        <X size={14} />
                      </button>
                    </div>
                  </div>
                )}
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={handleCopyZReport}
                    className="flex-1 h-11 rounded-2xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold flex items-center justify-center gap-2 shadow-xs active:scale-[0.98] transition-all cursor-pointer whitespace-nowrap"
                  >
                    {copiedZReport ? (
                      <>
                        <Check size={15} />
                        <span>Copied Report!</span>
                      </>
                    ) : (
                      <>
                        <Copy size={15} />
                        <span>Copy Summary</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={handlePrintZReport}
                    disabled={printingZReport}
                    className="h-11 px-4 rounded-2xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-60 text-slate-700 dark:text-slate-200 text-xs font-bold flex items-center justify-center gap-1.5 active:scale-[0.98] transition-all cursor-pointer whitespace-nowrap"
                  >
                    <Printer size={15} />
                    <span>
                      {printingZReport ? 'Printing...' : 'Print'}
                    </span>
                  </button>
                </div>
              </div>
                </motion.div>
              </div>
            )}
          </AnimatePresence>,
          document.body
        )}
    </motion.div>
  );
}



