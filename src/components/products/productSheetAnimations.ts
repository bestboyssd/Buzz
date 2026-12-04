export const SHEET_BACKDROP_TRANSITION = {
  duration: 0.22,
  ease: [0.22, 1, 0.36, 1] as const,
};

export const SHEET_VARIANTS = {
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

export const SHEET_ITEM_VARIANTS = {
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

