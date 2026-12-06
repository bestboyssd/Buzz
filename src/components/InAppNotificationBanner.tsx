import React, { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertOctagon,
  AlertTriangle,
  Bell,
  CheckCircle2,
  Clock,
  Info,
  X,
} from "lucide-react";
import { triggerHaptic } from "../lib/haptics";
import type { InAppNotificationDetail, InAppNotificationTone } from "../lib/utils";

interface QueuedBanner extends InAppNotificationDetail {
  id: string;
  receivedAt: number;
}

const AUTO_DISMISS_MS = 5500;
const MAX_VISIBLE_BANNERS = 3;

function getToneStyles(tone: InAppNotificationTone) {
  switch (tone) {
    case "danger":
      return {
        border: "border-rose-500/45 dark:border-rose-400/40",
        iconWrap: "bg-rose-500/15 border-rose-500/30 text-rose-500 dark:text-rose-400",
        accent: "bg-rose-500",
        Icon: AlertOctagon,
      };
    case "warning":
      return {
        border: "border-amber-500/45 dark:border-amber-400/40",
        iconWrap: "bg-amber-500/15 border-amber-500/30 text-amber-600 dark:text-amber-400",
        accent: "bg-amber-500",
        Icon: AlertTriangle,
      };
    case "success":
      return {
        border: "border-emerald-500/45 dark:border-emerald-400/40",
        iconWrap: "bg-emerald-500/15 border-emerald-500/30 text-emerald-600 dark:text-emerald-400",
        accent: "bg-emerald-500",
        Icon: CheckCircle2,
      };
    case "expiry":
      return {
        border: "border-orange-500/45 dark:border-orange-400/40",
        iconWrap: "bg-orange-500/15 border-orange-500/30 text-orange-600 dark:text-orange-400",
        accent: "bg-orange-500",
        Icon: Clock,
      };
    case "info":
      return {
        border: "border-indigo-500/40 dark:border-indigo-400/35",
        iconWrap: "bg-indigo-500/15 border-indigo-500/30 text-indigo-600 dark:text-indigo-400",
        accent: "bg-indigo-500",
        Icon: Info,
      };
    default:
      return {
        border: "border-violet-500/40 dark:border-violet-400/35",
        iconWrap: "bg-violet-500/15 border-violet-500/30 text-violet-600 dark:text-violet-400",
        accent: "bg-violet-500",
        Icon: Bell,
      };
  }
}

export function InAppNotificationBanner({
  performanceMode = false,
}: {
  performanceMode?: boolean;
}) {
  const [banners, setBanners] = useState<QueuedBanner[]>([]);
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const dismissBanner = (id: string) => {
    const t = timersRef.current.get(id);
    if (t) {
      clearTimeout(t);
      timersRef.current.delete(id);
    }
    setBanners((prev) => prev.filter((item) => item.id !== id));
  };

  useEffect(() => {
    const handleIncoming = (event: Event) => {
      const detail = (event as CustomEvent<InAppNotificationDetail>)?.detail;
      if (!detail || (!detail.title && !detail.body)) return;

      const id =
        detail.id ||
        `inapp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const tagKey = (detail.dedupeTag || `${detail.title}::${detail.body}`).trim();
      const slotKey = (detail.slotKey || "").trim();

      setBanners((prev) => {
        // Avoid stacking duplicate visible banners for the same alert or evolving slot (e.g., low_stock -> out_of_stock for same product)
        const filtered = prev.filter((item) => {
          const itemKey = (item.dedupeTag || `${item.title}::${item.body}`).trim();
          const itemSlot = (item.slotKey || "").trim();
          const matchesSameSlot = Boolean(slotKey && itemSlot && slotKey === itemSlot);
          const shouldReplace =
            item.id === id || itemKey === tagKey || matchesSameSlot;
          if (shouldReplace) {
            const oldTimer = timersRef.current.get(item.id);
            if (oldTimer) {
              clearTimeout(oldTimer);
              timersRef.current.delete(item.id);
            }
          }
          return !shouldReplace;
        });
        const nextItem: QueuedBanner = {
          ...detail,
          id,
          receivedAt: detail.timestamp || Date.now(),
        };
        const merged = [nextItem, ...filtered].slice(0, MAX_VISIBLE_BANNERS);
        return merged;
      });

      const existingTimer = timersRef.current.get(id);
      if (existingTimer) clearTimeout(existingTimer);
      const timer = setTimeout(() => {
        timersRef.current.delete(id);
        setBanners((prev) => prev.filter((item) => item.id !== id));
      }, AUTO_DISMISS_MS);
      timersRef.current.set(id, timer);
    };

    window.addEventListener("buzzInAppNotification", handleIncoming);
    return () => {
      window.removeEventListener("buzzInAppNotification", handleIncoming);
      timersRef.current.forEach((t) => clearTimeout(t));
      timersRef.current.clear();
    };
  }, []);

  if (banners.length === 0) return null;

  return (
    <div
      aria-live="polite"
      aria-atomic="false"
      className="fixed left-1/2 -translate-x-1/2 z-[950] w-[calc(100%-1.5rem)] max-w-md pointer-events-none flex flex-col gap-2"
      style={{ top: "calc(0.75rem + env(safe-area-inset-top))" }}
    >
      <AnimatePresence initial={false}>
        {banners.map((banner) => {
          const toneStyle = getToneStyles(banner.tone || "default");
          const IconComp = toneStyle.Icon;

          return (
            <motion.div
              key={banner.id}
              layout={!performanceMode}
              initial={
                performanceMode
                  ? { opacity: 1 }
                  : { opacity: 0, y: -22, scale: 0.96 }
              }
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={
                performanceMode
                  ? { opacity: 0 }
                  : { opacity: 0, y: -18, scale: 0.95 }
              }
              transition={
                performanceMode
                  ? { duration: 0 }
                  : { type: "spring", stiffness: 420, damping: 30, mass: 0.7 }
              }
              role="status"
              className={`pointer-events-auto relative overflow-hidden rounded-2xl bg-white/95 dark:bg-[#121726]/95 backdrop-blur-xl border ${toneStyle.border} shadow-2xl shadow-slate-950/20 dark:shadow-black/50`}
            >
              <div
                className={`absolute left-0 top-0 bottom-0 w-1 ${toneStyle.accent}`}
                aria-hidden="true"
              />
              <div className="flex items-start gap-3 pl-3.5 pr-2.5 py-3">
                <div
                  className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 mt-0.5 ${toneStyle.iconWrap}`}
                >
                  <IconComp size={17} />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-[13px] font-extrabold text-slate-900 dark:text-white leading-snug tracking-tight break-words">
                    {banner.title || "Buzz POS Alert"}
                  </p>
                  {banner.body && (
                    <p className="text-xs font-medium text-slate-600 dark:text-slate-300 leading-snug mt-0.5 break-words line-clamp-3">
                      {banner.body}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic("light");
                    dismissBanner(banner.id);
                  }}
                  aria-label="Dismiss notification"
                  className="w-7 h-7 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/10 transition-colors shrink-0 cursor-pointer"
                >
                  <X size={14} />
                </button>
              </div>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
