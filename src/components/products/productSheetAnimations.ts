export const SHEET_BACKDROP_TRANSITION = {
  duration: 0.18,
  ease: [0.22, 1, 0.36, 1] as const,
};

export const SHEET_VARIANTS = {
  hidden: {
    y: "100%",
    opacity: 0.75,
    scale: 0.99,
  },
  visible: {
    y: 0,
    opacity: 1,
    scale: 1,
    transition: {
      type: "spring" as const,
      stiffness: 460,
      damping: 33,
      mass: 0.68,
      staggerChildren: 0.024,
      delayChildren: 0.01,
    },
  },
  exit: {
    y: "102%",
    opacity: 0,
    scale: 0.99,
    transition: {
      duration: 0.16,
      ease: [0.32, 0, 0.67, 0] as const,
    },
  },
};

export const SHEET_ITEM_VARIANTS = {
  hidden: {
    opacity: 0,
    y: 10,
    scale: 0.985,
  },
  visible: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: {
      type: "spring" as const,
      stiffness: 490,
      damping: 31,
      mass: 0.64,
    },
  },
  exit: {
    opacity: 0,
    y: 5,
    scale: 0.985,
    transition: {
      duration: 0.1,
      ease: "easeIn" as const,
    },
  },
};

