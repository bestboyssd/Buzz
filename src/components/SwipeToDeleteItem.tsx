import React, { useState, useRef } from "react";
import {
  motion,
  useMotionValue,
  useTransform,
  animate,
  PanInfo,
} from "motion/react";
import { Trash2 } from "lucide-react";
import { triggerHaptic } from "../lib/haptics";

interface SwipeToDeleteItemProps {
  children: React.ReactNode;
  onDelete: () => void;
  onClick?: () => void;
  canDelete?: boolean;
  confirmBeforeDelete?: boolean;
  onUnauthorizedDelete?: () => void;
  threshold?: number;
  className?: string;
  roundedClassName?: string;
}

export function SwipeToDeleteItem({
  children,
  onDelete,
  onClick,
  canDelete = true,
  confirmBeforeDelete = false,
  onUnauthorizedDelete,
  threshold = 88,
  className = "",
  roundedClassName = "rounded-[24px]",
}: SwipeToDeleteItemProps) {
  const x = useMotionValue(0);
  const [isDeleting, setIsDeleting] = useState(false);
  const [collapsedHeight, setCollapsedHeight] = useState<number | null>(null);
  const hasTriggeredHapticRef = useRef(false);
  const isDraggingRef = useRef(false);
  const lastDragEndTimeRef = useRef(0);
  const containerRef = useRef<HTMLDivElement>(null);

  const absX = useTransform(x, (val) => Math.abs(val));
  const bgOpacity = useTransform(absX, [4, 24, threshold], [0, 0.9, 1]);
  const iconScale = useTransform(
    absX,
    [0, threshold * 0.6, threshold],
    [0.5, 0.9, 1.15]
  );
  const leftOpacity = useTransform(x, [0, 18, threshold], [0, 0.85, 1]);
  const rightOpacity = useTransform(x, [-threshold, -18, 0], [1, 0.85, 0]);

  const handleDragStart = () => {
    isDraggingRef.current = true;
    hasTriggeredHapticRef.current = false;
  };

  const handleDrag = (_: any, info: PanInfo) => {
    const dist = Math.abs(info.offset.x);
    if (dist >= threshold && !hasTriggeredHapticRef.current) {
      hasTriggeredHapticRef.current = true;
      triggerHaptic("medium");
    } else if (dist < threshold - 12 && hasTriggeredHapticRef.current) {
      hasTriggeredHapticRef.current = false;
      triggerHaptic("selection");
    }
  };

  const handleDragEnd = (_: any, info: PanInfo) => {
    lastDragEndTimeRef.current = Date.now();
    setTimeout(() => {
      isDraggingRef.current = false;
    }, 80);

    const offsetX = info.offset.x;
    const velocityX = info.velocity.x;
    const shouldTrigger =
      Math.abs(offsetX) >= threshold ||
      (Math.abs(offsetX) > 42 && Math.abs(velocityX) > 480);

    if (shouldTrigger) {
      if (!canDelete) {
        triggerHaptic("error");
        animate(x, 0, {
          type: "spring",
          stiffness: 560,
          damping: 34,
        });
        onUnauthorizedDelete?.();
        return;
      }

      if (confirmBeforeDelete) {
        triggerHaptic("heavy");
        animate(x, 0, {
          type: "spring",
          stiffness: 560,
          damping: 36,
        });
        onDelete();
        return;
      }

      triggerHaptic("heavy");
      const measuredHeight = containerRef.current?.offsetHeight ?? null;
      if (measuredHeight !== null) {
        setCollapsedHeight(measuredHeight);
      }

      const direction = offsetX >= 0 ? 1 : -1;
      const slideOutTarget =
        direction *
        (typeof window !== "undefined"
          ? Math.min(window.innerWidth, 460)
          : 380);

      animate(x, slideOutTarget, {
        duration: 0.16,
        ease: [0.32, 0, 0.67, 0],
        onComplete: () => {
          setIsDeleting(true);
          setTimeout(() => {
            onDelete();
          }, 160);
        },
      });
    } else {
      animate(x, 0, {
        type: "spring",
        stiffness: 560,
        damping: 36,
      });
    }
  };

  const handleClickCapture = (e: React.MouseEvent) => {
    if (
      isDraggingRef.current ||
      Date.now() - lastDragEndTimeRef.current < 160 ||
      Math.abs(x.get()) > 6
    ) {
      e.stopPropagation();
      e.preventDefault();
      return;
    }
    onClick?.();
  };

  return (
    <motion.div
      ref={containerRef}
      initial={false}
      style={
        collapsedHeight !== null && !isDeleting
          ? { height: collapsedHeight }
          : undefined
      }
      animate={
        isDeleting
          ? {
              opacity: 0,
              height: 0,
              marginTop: 0,
              marginBottom: 0,
              scale: 0.96,
            }
          : {
              opacity: 1,
            }
      }
      transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
      className={`relative select-none ${roundedClassName} ${
        isDeleting ? "overflow-hidden pointer-events-none" : ""
      } ${className}`}
    >
      {/* Material 3 Delete Action Track */}
      <motion.div
        style={{ opacity: bgOpacity }}
        aria-hidden="true"
        className={`absolute inset-0 bg-gradient-to-r from-rose-600 via-red-500 to-rose-600 ${roundedClassName} flex items-center justify-between px-5 pointer-events-none overflow-hidden shadow-inner`}
      >
        <motion.div
          style={{ scale: iconScale, opacity: leftOpacity }}
          className="flex items-center gap-2 text-white font-extrabold text-xs tracking-wide"
        >
          <div className="w-8 h-8 rounded-full bg-white/20 flex items-center justify-center">
            <Trash2 size={16} className="stroke-[2.5]" />
          </div>
          <span>Delete</span>
        </motion.div>

        <motion.div
          style={{ scale: iconScale, opacity: rightOpacity }}
          className="flex items-center gap-2 text-white font-extrabold text-xs tracking-wide"
        >
          <span>Delete</span>
          <div className="w-8 h-8 rounded-full bg-white/20 flex items-center justify-center">
            <Trash2 size={16} className="stroke-[2.5]" />
          </div>
        </motion.div>
      </motion.div>

      {/* Draggable Foreground Card */}
      <motion.div
        style={{ x, touchAction: "pan-y" }}
        drag={canDelete ? "x" : false}
        dragDirectionLock
        dragElastic={0.18}
        dragMomentum={false}
        onDragStart={handleDragStart}
        onDrag={handleDrag}
        onDragEnd={handleDragEnd}
        onClick={handleClickCapture}
        className={`relative z-10 ${roundedClassName} will-change-transform`}
      >
        {children}
      </motion.div>
    </motion.div>
  );
}
