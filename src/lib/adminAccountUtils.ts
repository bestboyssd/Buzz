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
