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

