import React from "react";
import { motion, AnimatePresence } from "motion/react";

export const formatDateToDMY = (timestamp: number | string | Date) => {
  const d = new Date(timestamp);
  if (isNaN(d.getTime())) return "";
  const day = String(d.getDate()).padStart(2, "0");
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const year = d.getFullYear();
  return `${day}/${month}/${year}`;
};

export function M3CircularProgress({
  size = 20,
  strokeWidth = 3.8,
  className = "",
}: {
  size?: number;
  strokeWidth?: number;
  className?: string;
}) {
  return (
    <svg
      className={`m3-circular-spinner ${className}`}
      width={size}
      height={size}
      viewBox="0 0 50 50"
      aria-hidden="true"
    >
      <circle
        cx="25"
        cy="25"
        r="20"
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth}
      />
    </svg>
  );
}

export function M3RefreshIndicator({
  active,
  label = "Syncing...",
}: {
  active: boolean;
  label?: string;
}) {
  return (
    <AnimatePresence>
      {active && (
        <motion.div
          initial={{ opacity: 0, height: 0, y: -8 }}
          animate={{ opacity: 1, height: "auto", y: 0 }}
          exit={{ opacity: 0, height: 0, y: -8 }}
          transition={{ type: "spring", stiffness: 420, damping: 30, mass: 0.7 }}
          className="overflow-hidden"
        >
          <div className="pb-3 flex flex-col items-center gap-2">
            {/* M3 Indeterminate Linear Progress Track */}
            <div className="w-full h-1 rounded-full bg-indigo-500/15 dark:bg-indigo-400/15 overflow-hidden relative text-indigo-600 dark:text-indigo-400">
              <div className="m3-linear-bar-1" />
              <div className="m3-linear-bar-2" />
            </div>
            {/* M3 Surface Container High Pull-to-Refresh Pill */}
            <div className="inline-flex items-center gap-2.5 pl-2.5 pr-4 py-1.5 rounded-full bg-[#f3edf7] dark:bg-[#222736] border border-indigo-500/20 dark:border-indigo-400/25 shadow-md shadow-indigo-500/10 text-indigo-600 dark:text-indigo-300">
              <div className="w-6 h-6 rounded-full bg-indigo-500/10 dark:bg-indigo-400/15 flex items-center justify-center">
                <M3CircularProgress size={15} strokeWidth={4.2} />
              </div>
              <span className="text-[11px] font-extrabold tracking-wide">
                {label}
              </span>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
