export interface SortableAdminAccount {
  uid?: string;
  allUids?: string[];
  isAdmin?: boolean;
  displayName?: string;
  email?: string;
  isOnline?: boolean;
  lastActive?: number;
  updatedAt?: number;
}

/**
 * Sorts registered user accounts strictly with Administrators at the top,
 * regardless of online status or recent activity timestamps.
 */
export function sortAccountsAdminsFirst<T extends SortableAdminAccount>(
  accounts: readonly T[],
  currentUid?: string | null
): T[] {
  const uid = String(currentUid || "").trim();
  return [...accounts].sort((a, b) => {
    const aIsAdmin = Boolean(a?.isAdmin);
    const bIsAdmin = Boolean(b?.isAdmin);
    if (aIsAdmin !== bIsAdmin) {
      return aIsAdmin ? -1 : 1;
    }

    if (uid) {
      const aIsSelf =
        a?.uid === uid || (Array.isArray(a?.allUids) && a.allUids.includes(uid));
      const bIsSelf =
        b?.uid === uid || (Array.isArray(b?.allUids) && b.allUids.includes(uid));
      if (aIsSelf !== bIsSelf) {
        return aIsSelf ? -1 : 1;
      }
    }

    const nameA = String(a?.displayName || a?.email || "").trim().toLowerCase();
    const nameB = String(b?.displayName || b?.email || "").trim().toLowerCase();
    if (nameA !== nameB) {
      return nameA.localeCompare(nameB);
    }

    const emailA = String(a?.email || "").trim().toLowerCase();
    const emailB = String(b?.email || "").trim().toLowerCase();
    if (emailA !== emailB) {
      return emailA.localeCompare(emailB);
    }

    return String(a?.uid || "").localeCompare(String(b?.uid || ""));
  });
}

/**
 * Determines the default Z-Report date preset ("today" vs "yesterday") when opening the Z-Report modal.
 * - If at least one non-cancelled bill exists on today's business date (12:00 AM midnight cutoff), opens "today".
 * - If zero bills have been billed today, opens the middle "yesterday" tab by default.
 */
export function getDefaultZReportPreset(
  bills: readonly any[],
  now: Date | number = Date.now()
): "today" | "yesterday" {
  const refDate = now instanceof Date ? new Date(now.getTime()) : new Date(now);
  if (Number.isNaN(refDate.getTime())) return "today";

  const dayStart = new Date(
    refDate.getFullYear(),
    refDate.getMonth(),
    refDate.getDate(),
    0,
    0,
    0,
    0
  ).getTime();
  const dayEnd = new Date(
    refDate.getFullYear(),
    refDate.getMonth(),
    refDate.getDate(),
    23,
    59,
    59,
    999
  ).getTime();

  const hasBillToday = Array.isArray(bills) && bills.some((b) => {
    if (!b || String(b.status || "").toLowerCase() === "cancelled") return false;
    const ts = new Date(b.date).getTime();
    return !Number.isNaN(ts) && ts >= dayStart && ts <= dayEnd;
  });

  return hasBillToday ? "today" : "yesterday";
}

/**
 * Resolves the anchor end-date for the 30-day gross sales chart using the exact same
 * rule as getDefaultZReportPreset:
 * - If at least one non-cancelled bill exists today, the 30-day chart ends at today (00:00:00.000).
 * - If zero bills exist today, the 30-day chart ends at yesterday (00:00:00.000).
 */
export function resolve30DayChartAnchorDate(
  bills: readonly any[],
  now: Date | number = Date.now()
): Date {
  const refDate = now instanceof Date ? new Date(now.getTime()) : new Date(now);
  if (Number.isNaN(refDate.getTime())) {
    const fallback = new Date();
    fallback.setHours(0, 0, 0, 0);
    return fallback;
  }

  const anchor = new Date(
    refDate.getFullYear(),
    refDate.getMonth(),
    refDate.getDate(),
    0,
    0,
    0,
    0
  );

  if (getDefaultZReportPreset(bills, refDate) === "yesterday") {
    anchor.setDate(anchor.getDate() - 1);
  }

  return anchor;
}

/**
 * Formats an account's activity timestamp into a human-friendly "Last seen ..." label:
 * - "Last seen 1 min ago" / "Last seen X mins ago" (< 60 minutes)
 * - "Last seen 1h ago" / "Last seen Xh ago" (>= 60 minutes on the same calendar day)
 * - "Last seen today" (fallback when on the same calendar day)
 * - "Last seen yesterday" (on the previous calendar day)
 * - "Last seen DD/MM/YYYY" (e.g., "Last seen 14/12/2026" for older dates)
 */
export function formatLastSeenLabel(
  lastSeenTs?: number | string | Date | null,
  now: number | Date = Date.now()
): string {
  if (lastSeenTs === null || lastSeenTs === undefined || lastSeenTs === "" || lastSeenTs === 0) {
    return "No recent activity";
  }
  const seenDate = lastSeenTs instanceof Date ? lastSeenTs : new Date(Number(lastSeenTs) || lastSeenTs);
  const seenMs = seenDate.getTime();
  if (Number.isNaN(seenMs) || seenMs <= 0) {
    return "No recent activity";
  }

  const nowDate = now instanceof Date ? now : new Date(now);
  const nowMs = nowDate.getTime();
  const diffMs = Math.max(0, nowMs - seenMs);
  const diffMins = Math.floor(diffMs / 60000);

  const todayStart = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate(),
    0,
    0,
    0,
    0
  ).getTime();
  const yesterdayStart = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate() - 1,
    0,
    0,
    0,
    0
  ).getTime();

  if (diffMins < 60 && seenMs >= yesterdayStart) {
    const mins = Math.max(1, diffMins);
    return mins === 1 ? "Last seen 1 min ago" : `Last seen ${mins} mins ago`;
  }

  if (seenMs >= todayStart) {
    const hours = Math.floor(diffMins / 60);
    if (hours >= 1 && hours < 12) {
      return `Last seen ${hours}h ago`;
    }
    return "Last seen today";
  }

  if (seenMs >= yesterdayStart && seenMs < todayStart) {
    return "Last seen yesterday";
  }

  const day = String(seenDate.getDate()).padStart(2, "0");
  const month = String(seenDate.getMonth() + 1).padStart(2, "0");
  const year = seenDate.getFullYear();
  return `Last seen ${day}/${month}/${year}`;
}

export const SHEET_UPWARD_DRAG_SHAKE_OFFSET_PX = -35;

export const SHEET_HANDLE_SHAKE_KEYFRAMES = {
  x: [-6, 6, -6, 6, -3, 3, 0],
  y: [-2, 2, -2, 2, 0],
};

/**
 * Returns true when a bottom sheet (Update Inventory, Batch Details, or Daily Z-Report)
 * is dragged upward past the -35px resistance threshold and should trigger the
 * drag-handle shake animation + medium haptic feedback.
 */
export function shouldTriggerSheetUpwardDragShake(
  offsetY: number,
  isAlreadyShaking: boolean
): boolean {
  if (isAlreadyShaking) return false;
  return Number.isFinite(offsetY) && offsetY < SHEET_UPWARD_DRAG_SHAKE_OFFSET_PX;
}

/** Identifies standalone general questions and greetings that need no Buzz store context. */
export function isFastGeneralQuestion(rawPrompt: string): boolean {
  const prompt = String(rawPrompt || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/^[\s"'`([{]+|[\s"'`.,!?;:…।॥)\]}]+$/gu, "")
    .trim();
  if (!prompt || prompt.length > 120) return false;

  if (/^(?:hi+|hey+|hello+|hullo+|yo+|sup|what'?s up|wassup|how are you|how's it going|are you there|tell me a joke|who are you|what can you do|namaste|nomoskar|good morning|good afternoon|good evening|gm|ge|thanks?|thank you|thx|হাই|হ্যালো|নমস্কার|কেমন আছো|কেমন আছেন|কি খবর|কী খবর|नमस्ते|नमस्कार|हाय|हैलो|कैसे हो|कैसे हैं|धन्यवाद)(?:\s+(?:there|buzz|buddy|friend|সবাই|আপনি|भाई|दोस्त))?$/iu.test(prompt)) {
    return true;
  }

  const storeOrMutationTerms =
    /\b(?:buzz\s*pos|smartrooti|store|inventory|catalog|products?|items?|stock|restock|price|selling|buy|cost|bill|receipt|transaction|sales?|revenue|profit|margin|expenses?|udhar|udhaar|credit|cashier|customer|staff|admins?|accounts?|users?|roles?|sync|quantity|units?|orders?|how\s+many|how\s+much|add|create|update|set|change|edit|adjust|increase|decrease|reduce|delete|remove|void|cancel|purge|clear|reset|recommend|suggest|images?|photos?|pictures?|videos?|clips?|attachments?|uploads?|analyze|describe)\b/i;
  if (storeOrMutationTerms.test(prompt)) return false;

  const asksCurrentAppVersion = /\b(?:app\s+)?version\b.{0,24}\b(?:this|the\s+app|buzz)\b/i.test(prompt);
  if (
    !asksCurrentAppVersion &&
    /\b(?:it|this|that|these|those|them|they|again|same|also|previous|earlier|before|above|below|else|more|elaborate|continue|repeat|meaning)\b/i.test(prompt)
  ) {
    return false;
  }

  // Short bare or conversational follow-ups depend on prior turns
  if (
    /^(?:why|how|what|who|when|where|explain|clarify|elaborate|continue)(?:\s+(?:not|now|then|so|though|about))?$/i.test(prompt) ||
    /^(?:what|how)\s+about\b/i.test(prompt)
  ) {
    return false;
  }

  const standaloneMath =
    /^[-+]?\d+(?:\.\d+)?\s*(?:[+\-*/x×÷])\s*[-+]?\d+(?:\.\d+)?(?:\s*[=.?])?$/i;
  const generalQuestionStart =
    /^(?:what|who|where|when|why|how|is|are|can|could|do|does|did|will|would|should|define|explain|tell\s+me)\b/i;
  return standaloneMath.test(prompt) || generalQuestionStart.test(prompt);
}

/** Keeps fast-path questions intact for backend classification. */
export function formatOutgoingPromptForFastLiveGemini(rawPrompt: string): string {
  const trimmed = String(rawPrompt || "").trim();
  if (isFastGeneralQuestion(trimmed)) return trimmed;
  if (!trimmed || trimmed.length > 52 || /\((?:Greet|Reply)\b/i.test(trimmed)) {
    return trimmed;
  }
  if (
    /[\d\u09E6-\u09EF\u0980-\u09FF\u0900-\u097F]/.test(trimmed) ||
    /\b(add|create|new|update|set|change|edit|adjust|increase|decrease|reduce|restock|delete|remove|void|cancel|purge|clear|reset|cost|expense|borrow|due|stock|price|rate|bill|receipt|transaction|product|item|catalog|inventory|image|photo|picture|pic|use|admin|role|promote|demote|revenue|sale|sales|profit|margin|low|out\s+of|recommend|suggest|list|show|many|much|left|available|pi|calculate|math|barao|bariye|komao|komiye|koro|korun|dao|dam|stok|koto|ache|bikri|taka)\b/i.test(
      trimmed
    )
  ) {
    return trimmed;
  }
  if (
    /^(?:yo+|hi+|hey+|hello+|hlw+|sup+|what'?s\s+up|wassup|namaste|nomoskar|kemon\s+acho|ki\s+khobor|good\s+(?:morning|afternoon|evening)|gm|ge)[!.?\s]*$/i.test(
      trimmed
    )
  ) {
    return `${trimmed} (Greet me warmly in 1-2 short sentences and ask how you can help with SmartRooti today?)`;
  }
  return `${trimmed} (Reply playfully and warmly in 1-2 complete sentences and ask how you can help with SmartRooti today?)`;
}

/**
 * Detects if a streamed AI reply was cut off prematurely mid-sentence or stopped after a 1-2 word
 * laugh/fragment (e.g. "Ha ha", "Haha,", "... Pretty", or "আপনার একদম সঠিক প্রশ্ন! আমার আগের উত্তরে ভুলে ₹").
 */
export function isTruncatedOrIncompleteAiReply(rawReply: string): boolean {
  const text = String(rawReply || "").trim();
  if (!text) return true;

  // Unclosed code fence or unclosed bold span indicates a mid-token stream cutoff
  if ((text.match(/```/g) || []).length % 2 !== 0) return true;
  if ((text.match(/\*\*/g) || []).length % 2 !== 0) return true;

  const core = text.replace(/[*_~`]+$/g, "").trim();
  if (!core) return true;

  if (/^(?:ha\s*ha+|haha+|hehe+|lol+|hmm+|oh+|ah+|well|so|pretty|sure|okay|ok)[,.\s]*$/i.test(core)) {
    return true;
  }

  // Dangling punctuation, open brackets, operators, or bare currency symbols with no digits after them (e.g. "ভুলে ₹")
  if (/[,;(\[{-]$/.test(core)) {
    return true;
  }
  if (/(?:[₹$€£]|\b(?:rs|inr)\.?)\s*$/i.test(core)) {
    return true;
  }
  if (/(?:[+×÷=<>]|->|➔|→)\s*$/.test(core)) {
    return true;
  }

  const lastLineRaw = text.split(/\n+/).pop()?.trim() || text;
  const lastLine = core.split(/\n+/).pop()?.trim() || core;
  if (!lastLine) return true;

  const hasTerminalEnding =
    /[.!?।॥…:”"'’)\]}*`]$/.test(lastLineRaw) ||
    /[.!?।॥…:”"'’)\]}]$/.test(lastLine) ||
    /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]$/u.test(lastLineRaw);

  if (!hasTerminalEnding) {
    if (
      lastLine.length < 24 ||
      /\b(?:and|or|but|with|to|for|of|in|on|at|by|from|that|which|who|is|are|was|were|be|been|have|has|had|will|would|can|could|should|a|an|the|my|your|our|their|its|very|pretty|really|so|too|quite|just|also|like|as|because|if|when|while)$/i.test(
        lastLine
      ) ||
      /(?:এবং|বা|কিন্তু|জন্য|থেকে|সাথে|করে|হয়েছে\s+কিন্তু|ভুলে|বলে|হিসেবে|মধ্যে|অথবা|और|या|लेकिन|के|में|से|को|का|की)\s*$/u.test(
        lastLine
      )
    ) {
      return true;
    }

    // A multi-word prose sentence (not a bullet/numbered list item or Key: Value row)
    // in English, Bengali, or Hindi must end with terminal punctuation (. ! ? । ॥ etc.)
    const isListOrKeyValueLine =
      /^(?:[-•*▪▸]|\d+[.)])\s+/.test(lastLineRaw) ||
      /^[^:\n]{1,32}:\s+\S+/.test(lastLineRaw);
    if (!isListOrKeyValueLine && /\s/.test(lastLine)) {
      return true;
    }
  }

  return false;
}

export interface ForcedLogoutCheckInput {
  forcedLogoutAt: number;
  sessionStart: number;
  lastHandledForcedLogoutAt?: number;
  isAdmin?: boolean;
}

/**
 * Determines whether a session must be forcibly signed out by a global "Log Out All" signal.
 * Enforces logout across ALL active sessions (both regular users and administrators)
 * whenever `forcedLogoutAt > sessionStart` and this specific `forcedLogoutAt` timestamp
 * has not already been handled prior to the user's current login.
 */
export function shouldEnforceForcedLogout(input: ForcedLogoutCheckInput): boolean {
  const forcedLogoutAt = Number(input?.forcedLogoutAt || 0);
  const sessionStart = Number(input?.sessionStart || 0);
  const lastHandled = Number(input?.lastHandledForcedLogoutAt || 0);
  if (!Number.isFinite(forcedLogoutAt) || forcedLogoutAt <= 0) {
    return false;
  }
  if (Number.isFinite(lastHandled) && lastHandled >= forcedLogoutAt) {
    return false;
  }
  return forcedLogoutAt > sessionStart;
}
