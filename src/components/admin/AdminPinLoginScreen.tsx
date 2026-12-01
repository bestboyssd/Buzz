import { motion } from "motion/react";
import { ArrowLeft, Lock, AlertTriangle, Shield, Delete } from "lucide-react";

export function AdminPinLoginScreen({
  isAdmin,
  failedAttempts,
  lockedByAdmin,
  pin,
  error,
  success,
  onExitAdmin,
  onNavigateHome,
  onPinInput,
  onBackspace,
}: {
  isAdmin: boolean;
  failedAttempts: number;
  lockedByAdmin: boolean;
  pin: string;
  error: boolean;
  success: boolean;
  onExitAdmin: () => void;
  onNavigateHome: () => void;
  onPinInput: (digit: string) => void;
  onBackspace: () => void;
}) {
  return (
    <motion.div
      key="admin-pin-login-view"
      initial={{ opacity: 0, y: 8, scale: 0.992 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{
        opacity: 0,
        y: -4,
        scale: 0.992,
        transition: { duration: 0.11, ease: [0.32, 0, 0.67, 0] },
      }}
      transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
      className="pb-4 px-4 pt-2 max-w-sm mx-auto h-[calc(100dvh-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px))] max-h-[100dvh] overflow-hidden select-none touch-none flex flex-col justify-between relative transform-gpu"
    >
      <header className="w-full flex items-center justify-between pt-1 shrink-0">
        <button
          onClick={onExitAdmin}
          className="w-11 h-11 flex-shrink-0 flex items-center justify-center bg-slate-50 hover:bg-slate-100 dark:bg-slate-900/80 dark:hover:bg-slate-850 text-slate-800 dark:text-slate-100 border border-slate-200/80 dark:border-slate-800 rounded-2xl shadow-sm active:scale-95 transition-all outline-none"
        >
          <ArrowLeft size={18} />
        </button>
        <span className="text-[10px] font-extrabold uppercase tracking-widest text-slate-400 dark:text-slate-500">
          Security Terminal
        </span>
      </header>

      {(!isAdmin && failedAttempts >= 3) || lockedByAdmin ? (
        <div className="text-center my-auto px-4">
          <div className="w-20 h-20 rounded-3xl bg-rose-500/10 dark:bg-rose-500/20 flex items-center justify-center mx-auto mb-6 border border-rose-500/20 animate-pulse">
            {lockedByAdmin ? (
              <Lock className="text-rose-600 dark:text-rose-400" size={36} />
            ) : (
              <AlertTriangle
                className="text-rose-600 dark:text-rose-400"
                size={36}
              />
            )}
          </div>
          <h1 className="text-2xl font-black tracking-tight text-rose-600 dark:text-rose-400">
            Access Restricted
          </h1>
          <p className="text-slate-500 dark:text-slate-400 mt-3 text-sm leading-relaxed">
            {lockedByAdmin
              ? "Your access to the Admin Terminal has been locked by an Administrator."
              : "You have exceeded the maximum limit of failed admin attempts. This incident has been logged."}
          </p>
          <button
            onClick={onNavigateHome}
            className="mt-8 px-6 py-3 w-full bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-2xl font-bold text-sm transition-all border border-slate-200/50 dark:border-slate-700/50"
          >
            Go Back to Home
          </button>
        </div>
      ) : (
        <div className="my-auto flex flex-col items-center w-full">
          <div className="mb-4 sm:mb-6 text-center">
            <div className="w-20 h-20 sm:w-22 sm:h-22 rounded-3xl bg-gradient-to-tr from-indigo-500/10 via-purple-500/5 to-pink-500/5 dark:from-indigo-500/20 dark:via-purple-500/10 dark:to-pink-500/10 relative flex items-center justify-center mx-auto mb-4 border border-indigo-100/30 dark:border-indigo-500/30 shadow-[0_8px_30px_rgb(99,102,241,0.06)] dark:shadow-[0_8px_30px_rgb(99,102,241,0.15)] p-0.5">
              <div className="absolute inset-0 bg-indigo-500/5 dark:bg-indigo-400/5 blur-xl rounded-3xl" />
              <div className="w-full h-full bg-white dark:bg-slate-900 rounded-[1.35rem] flex items-center justify-center">
                <Shield
                  className="text-indigo-600 dark:text-indigo-400 drop-shadow-[0_2px_8px_rgba(99,102,241,0.2)]"
                  size={36}
                />
              </div>

              <div className="absolute -bottom-1 -right-1 w-7 h-7 rounded-2xl bg-slate-900 dark:bg-slate-100 flex items-center justify-center shadow-md border border-indigo-100/40 dark:border-slate-800">
                <Lock className="text-white dark:text-slate-900" size={13} />
              </div>
            </div>

            <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-transparent bg-clip-text bg-gradient-to-r from-slate-950 via-indigo-950 to-slate-950 dark:from-white dark:via-indigo-100 dark:to-white">
              Admin{" "}
              <span className="text-indigo-600 dark:text-indigo-400">
                Login
              </span>
            </h1>
            <p className="text-slate-400 dark:text-slate-500 text-[10px] font-extrabold uppercase tracking-widest mt-1.5">
              Enter 4-Digit Security PIN
            </p>
            {failedAttempts > 0 && (
              <p className="text-rose-600 dark:text-rose-400 text-xs font-bold mt-2 bg-rose-500/10 px-3 py-0.5 rounded-full border border-rose-500/20 inline-block">
                Failed attempts: {failedAttempts}/3
              </p>
            )}
          </div>

          <motion.div
            animate={error ? { x: [-10, 10, -8, 8, -4, 4, 0] } : { x: 0 }}
            transition={{ duration: 0.36 }}
            className="flex gap-4 mb-6 sm:mb-8 justify-center"
          >
            {[0, 1, 2, 3].map((i) => {
              const isFilled = i < pin.length;
              return (
                <motion.div
                  key={i}
                  initial={false}
                  animate={{
                    scale: isFilled ? 1.22 : 1,
                    y: isFilled ? -2 : 0,
                  }}
                  transition={{ type: "spring", stiffness: 560, damping: 22, mass: 0.5 }}
                  className={`w-4 h-4 rounded-full transition-colors duration-200 ${
                    isFilled
                      ? error
                        ? "bg-rose-500 shadow-[0_0_12px_rgba(244,63,94,0.6)]"
                        : success
                        ? "bg-emerald-500 shadow-[0_0_12px_rgba(16,185,129,0.6)]"
                        : "bg-indigo-600 dark:bg-indigo-400 shadow-[0_0_12px_rgba(99,102,241,0.6)]"
                      : "bg-slate-200 dark:bg-slate-800"
                  }`}
                />
              );
            })}
          </motion.div>

          <div className="grid grid-cols-3 gap-3 sm:gap-3.5 w-full px-4">
            {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((num, idx) => (
              <motion.button
                key={num}
                initial={{ opacity: 0, y: 14, scale: 0.92 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                whileHover={{ y: -2, scale: 1.03 }}
                whileTap={{ scale: 0.88 }}
                transition={{
                  type: "spring",
                  stiffness: 520,
                  damping: 28,
                  mass: 0.55,
                  delay: idx * 0.018,
                }}
                onClick={() => onPinInput(num.toString())}
                className="text-2xl font-black bg-white/80 dark:bg-[#1b1f2b] hover:bg-[#f8f5fc] dark:hover:bg-[#222736] active:bg-[#f0ebf8] dark:active:!bg-[#262b3c] backdrop-blur-md rounded-2xl h-14 sm:h-15 flex items-center justify-center text-slate-850 dark:text-slate-100 border border-slate-200/60 dark:border-slate-800/80 shadow-sm transition-colors duration-150 outline-none cursor-pointer"
              >
                {num}
              </motion.button>
            ))}
            <div />
            <motion.button
              initial={{ opacity: 0, y: 14, scale: 0.92 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              whileHover={{ y: -2, scale: 1.03 }}
              whileTap={{ scale: 0.88 }}
              transition={{
                type: "spring",
                stiffness: 520,
                damping: 28,
                mass: 0.55,
                delay: 9 * 0.018,
              }}
              onClick={() => onPinInput("0")}
              className="text-2xl font-black bg-white/80 dark:bg-[#1b1f2b] hover:bg-[#f8f5fc] dark:hover:bg-[#222736] active:bg-[#f0ebf8] dark:active:!bg-[#262b3c] backdrop-blur-md rounded-2xl h-14 sm:h-15 flex items-center justify-center text-slate-850 dark:text-slate-100 border border-slate-200/60 dark:border-slate-800/80 shadow-sm transition-colors duration-150 outline-none cursor-pointer"
            >
              0
            </motion.button>
            <motion.button
              initial={{ opacity: 0, y: 14, scale: 0.92 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              whileHover={{ y: -2, scale: 1.03 }}
              whileTap={{ scale: 0.88 }}
              transition={{
                type: "spring",
                stiffness: 520,
                damping: 28,
                mass: 0.55,
                delay: 10 * 0.018,
              }}
              onClick={onBackspace}
              className="text-2xl font-black bg-white/80 dark:bg-[#1b1f2b] hover:bg-[#f8f5fc] dark:hover:bg-[#222736] active:bg-[#f0ebf8] dark:active:!bg-[#262b3c] backdrop-blur-md rounded-2xl h-14 sm:h-15 flex items-center justify-center text-slate-400 dark:text-slate-500 border border-slate-200/60 dark:border-slate-800/80 shadow-sm transition-colors duration-150 outline-none cursor-pointer"
            >
              <Delete size={22} className="stroke-[2.5]" />
            </motion.button>
          </div>
        </div>
      )}
      <div className="w-full text-center text-[10px] text-slate-400 dark:text-slate-600 font-medium py-1 shrink-0">
        Terminal Secured with 256-bit Firestore Encryption
      </div>
      <style>
        {"#bottom-nav-container { display: none !important; } #app-scroll-container { overflow: hidden !important; overscroll-behavior: none !important; touch-action: none !important; padding-bottom: env(safe-area-inset-bottom, 0px) !important; height: 100dvh !important; }"}
      </style>
    </motion.div>
  );
}
