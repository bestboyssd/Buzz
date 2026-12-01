import React, { useRef, useState } from "react";
import { motion, useMotionValue, useTransform, animate, PanInfo } from "motion/react";
import { Trash2 } from "lucide-react";
import { triggerHaptic } from "../lib/haptics";

interface SwipeToDeleteItemProps {
  children: React.ReactNode;
  onDelete: () => void | Promise<void>;
  onClick?: () => void;
  disabled?: boolean;
  canDelete?: boolean;
  onUnauthorizedDelete?: () => void;
  className?: string;
  roundedClassName?: string;
  deleteLabel?: string;
}

/**
 * Water-smooth right-to-left swipe-to-delete wrapper.
 * Locks direction to horizontal drag so vertical scrolling stays 100% native and effortless.
 * Crosses threshold (-90px or fast flick left) -> glides off-screen and collapses height smoothly.
 */
export function SwipeToDeleteItem({
  children,
  onDelete,
  onClick,
  disabled = false,
  canDelete = true,
  onUnauthorizedDelete,
  className = "",
  roundedClassName = "rounded-[24px]",
  deleteLabel = "Delete",
}: SwipeToDeleteItemProps) {
  const x = useMotionValue(0);
  const [isDeleting, setIsDeleting] = useState(false);
  const [thresholdReached, setThresholdReached] = useState(false);
  const thresholdHapticFiredRef = useRef(false);
  const wasDraggingRef = useRef(false);

  const SWIPE_THRESHOLD = -88;
  const VELOCITY_THRESHOLD = -420;

  // Fluid transforms for the reveal background & icon
  const bgOpacity = useTransform(x, [0, -18, -75, -130], [0, 0.65, 0.96, 1]);
  const iconScale = useTransform(x, [0, -45, -88, -140], [0.65, 0.88, 1.08, 1.15]);
  const iconTranslateX = useTransform(x, [0, -88, -150], [18, 0, -6]);
  const cardScale = useTransform(x, [0, -90, -160], [1, 0.99, 0.975]);

  const handleDragStart = () => {
    wasDraggingRef.current = true;
    thresholdHapticFiredRef.current = false;
  };

  const handleDrag = (_: MouseEvent | TouchEvent | PointerEvent, info: PanInfo) => {
    if (info.offset.x <= SWIPE_THRESHOLD) {
      if (!thresholdHapticFiredRef.current) {
        thresholdHapticFiredRef.current = true;
        setThresholdReached(true);
        triggerHaptic("selection");
      }
    } else if (thresholdHapticFiredRef.current && info.offset.x > SWIPE_THRESHOLD + 12) {
      thresholdHapticFiredRef.current = false;
      setThresholdReached(false);
    }
  };

  const handleDragEnd = (_: MouseEvent | TouchEvent | PointerEvent, info: PanInfo) => {
    setTimeout(() => {
      wasDraggingRef.current = false;
    }, 60);

    const shouldTrigger =
      info.offset.x <= SWIPE_THRESHOLD ||
      (info.offset.x <= -48 && info.velocity.x <= VELOCITY_THRESHOLD);

    if (shouldTrigger) {
      if (!canDelete) {
        triggerHaptic("error");
        setThresholdReached(false);
        animate(x, 0, {
          type: "spring",
          stiffness: 520,
          damping: 34,
          mass: 0.65,
        });
        onUnauthorizedDelete?.();
        return;
      }

      triggerHaptic("heavy");
      setIsDeleting(true);
      const slideOutTarget =
        typeof window !== "undefined" ? -Math.max(340, window.innerWidth * 0.95) : -380;

      animate(x, slideOutTarget, {
        duration: 0.24,
        ease: [0.22, 1, 0.36, 1],
      }).finished.then(() => {
        onDelete();
      });
    } else {
      setThresholdReached(false);
      animate(x, 0, {
        type: "spring",
        stiffness: 520,
        damping: 36,
        mass: 0.6,
      });
    }
  };

  return (
    <motion.div
      layout="position"
      initial={false}
      animate={
        isDeleting
          ? {
              opacity: 0,
              height: 0,
              marginBottom: 0,
              marginTop: 0,
              scale: 0.94,
            }
          : {
              opacity: 1,
              scale: 1,
            }
      }
      exit={{
        opacity: 0,
        height: 0,
        marginBottom: 0,
        marginTop: 0,
        scale: 0.94,
        transition: { duration: 0.24, ease: [0.22, 1, 0.36, 1] },
      }}
      transition={{
        duration: 0.26,
        ease: [0.22, 1, 0.36, 1],
      }}
      className={`relative select-none overflow-hidden ${roundedClassName}`}
    >
      {/* Crimson delete reveal track behind card */}
      <motion.div
        style={{ opacity: bgOpacity }}
        aria-hidden="true"
        className={`absolute inset-0 flex items-center justify-end pr-5 pointer-events-none ${roundedClassName} ${
          thresholdReached
            ? "bg-gradient-to-l from-rose-600 via-rose-500 to-rose-500/80 dark:from-rose-600 dark:via-rose-600/90 dark:to-rose-900/60"
            : "bg-gradient-to-l from-rose-500/90 via-rose-500/75 to-rose-500/30 dark:from-rose-600/80 dark:via-rose-600/60 dark:to-rose-950/30"
        } transition-colors duration-150`}
      >
        <motion.div
          style={{ scale: iconScale, x: iconTranslateX }}
          className="flex items-center gap-2 text-white font-extrabold text-xs tracking-wide uppercase"
        >
          <div
            className={`w-9 h-9 rounded-full flex items-center justify-center transition-transform duration-150 ${
              thresholdReached
                ? "bg-white/25 shadow-sm scale-105"
                : "bg-white/15"
            }`}
          >
            <Trash2 size={16} className="text-white" />
          </div>
          <span className="pr-1">{deleteLabel}</span>
        </motion.div>
      </motion.div>

      {/* Foreground draggable activity card */}
      <motion.div
        style={{ x, scale: cardScale, touchAction: "pan-y" }}
        drag={disabled || isDeleting ? false : "x"}
        dragDirectionLock
        dragConstraints={{ left: -160, right: 0 }}
        dragElastic={{ left: 0.28, right: 0.03 }}
        onDragStart={handleDragStart}
        onDrag={handleDrag}
        onDragEnd={handleDragEnd}
        onClick={() => {
          if (wasDraggingRef.current || isDeleting) return;
          onClick?.();
        }}
        className={`relative z-10 transform-gpu ${className}`}
      >
        {children}
      </motion.div>
    </motion.div>
  );
}
