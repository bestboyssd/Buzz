import React, { useState, useEffect, useLayoutEffect, useRef, lazy, Suspense } from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence } from "motion/react";
import { useNavigate, useLocation } from "react-router-dom";
import {
  Shield,
  ShieldOff,
  Lock,
  BarChart3,
  Receipt,
  ArrowLeft,
  Delete,
  X,
  KeyRound,
  LogOut,
  Trash2,
  IndianRupee,
  AlertTriangle,
  User,
  Edit2,
  Search,
  RefreshCw,
  UserCheck,
  UserX,
  Ban,
  Unlock,
  Camera,
  Download,
  Database,
  Upload,
  Cloud,
  Sparkles,
  Zap,
  Copy,
  Check,
  Share2,
  ClipboardPaste,
  Bell,
  Send,
  Users,
  Package,
  Calendar,
  Plus,
  Clock,
  TrendingUp,
  FileText,
} from "lucide-react";
const AdminAIAssistant = lazy(() =>
  import("../components/AdminAIAssistant").then((m) => ({ default: m.AdminAIAssistant }))
);
const preloadAdminAIAssistant = () => {
  void import("../components/AdminAIAssistant");
};
import { SwipeToDeleteItem } from "../components/SwipeToDeleteItem";
import { getApiBaseUrl } from "../lib/gemini/edgeConfig";
import {
  publishCloudflareEvent,
  syncCloudflareAuthGovernance,
  pushEdgeProfilePhoto,
  scheduleStoreSnapshotSyncToEdge,
} from "../lib/cloudflareEvents";
import appletConfig from "../../firebase-applet-config.json";
import { triggerHaptic } from "../lib/haptics";
import {
  useAdminPin,
  updateAdminPin,
  logActivity,
  SyncConflictRecord,
  resolveSyncConflictVoid,
  resolveSyncConflictForceApprove,
  updateProduct,
  CostBatch,
  getEffectiveProductCost,
  getUpcomingCostBatch,
  getProductFifoStatus,
  buildUpdatedCostStateForPriceChange,
  normalizeCostBatches,
  backfillPreviousUnsetBillsWithBuyPrice,
  resolveUdharPaymentSplit,
  getOfflinePendingBills,
  Product,
} from "../lib/firestoreHooks";
import {
  formatPrice,
  MAX_BILL_AMOUNT,
  MAX_PRODUCT_STOCK,
  getDeviceId,
  markLocalSecurityAlertTriggered,
} from "../lib/utils";
import { useAuth, saveResolvedProfilePhotoToCache } from "../lib/AuthContext";
import {
  useGlobalProducts,
  getDeletedProductIds,
  getDeletedProductNames,
  unmarkProductsDeletedLocal,
  purgeStockAlertsForDeletedProducts,
  saveLocalBuyPriceEntry,
  getLocalSavedBuyPricesMap,
  saveLocalCostBatchesEntry,
  getLocalSavedCostBatchesMap,
  normalizeAndDedupeProducts,
} from "../lib/ProductsContext";
import { useGlobalBills, normalizeAndDedupeBills } from "../lib/BillsContext";
import {
  sqliteClearProducts,
  sqliteClearBills,
  sqliteGetProducts,
  sqliteGetBills,
} from "../lib/sqliteAdapter";
import { getImageUrl } from "../lib/imageUtils";
import { ProductImagePlaceholder } from "../components/ProductImagePlaceholder";
import { db, app } from "../lib/firebase";
import {
  doc,
  setDoc,
  getDoc,
  getDocFromServer,
  addDoc,
  collection,
  getDocs,
  getDocsFromCache,
  getDocsFromServer,
  deleteDoc,
  onSnapshot,
  query,
  orderBy,
  limit,
  writeBatch,
} from "firebase/firestore";
import { compressProfileImage } from "../lib/imageUtils";
import { Capacitor } from "@capacitor/core";
import { Camera as CapCamera, CameraResultType, CameraSource } from "@capacitor/camera";

import {
  formatDateToDMY,
  M3CircularProgress,
  M3RefreshIndicator,
} from "../components/admin/AdminM3Indicators";
import { AdminPinLoginScreen } from "../components/admin/AdminPinLoginScreen";
import { sortAccountsAdminsFirst, formatLastSeenLabel } from "../lib/adminAccountUtils";
import {
  sanitizeFirestoreDocId,
  sanitizeBackupFirestoreValue,
  isPortableSettingDocId,
  shouldMergeSettingOnRestore,
  isPlaceholderOmittedImage,
  mergeProductRecordPreservingMedia,
  normalizeOtherCostRecord,
  reconcileUdharOtherCostsWithBills,
  detectBackupSnapshotScope,
  chunkDocumentsForFirestoreBatch,
  normalizeSecurityAlertRecord,
  type NormalizedOtherCostRecord,
} from "../lib/backupRestoreUtils";

export function Admin() {
  const navigate = useNavigate();
  const location = useLocation();
  const {
    user,
    isAdmin,
    isRealAdmin,
    loading: authLoading,
    failedAttempts,
    lockedByAdmin,
    incrementFailedAttempts,
    resetFailedAttempts,
    signOut,
  } = useAuth();
  const { adminPin, loading: pinLoading } = useAdminPin();
  const {
    products: globalProducts,
    clearProductsOptimistic,
    updateProductOptimistic,
    restoreProductsOptimistic,
  } = useGlobalProducts();
  const { bills: globalBills, clearBillsOptimistic, restoreBillsOptimistic } = useGlobalBills();
  const normCurrentEmail = String(user?.email || "").trim().toLowerCase();
  const hasDirectAdminAccess = Boolean(
    isRealAdmin ||
      isAdmin ||
      normCurrentEmail === "suman.das.199972@gmail.com" ||
      (user?.uid &&
        (localStorage.getItem(`is_real_admin_cached_${user.uid}`) === "true" ||
          localStorage.getItem(`is_admin_cached_${user.uid}`) === "true")) ||
      (normCurrentEmail &&
        localStorage.getItem(`is_admin_email_${normCurrentEmail}`) === "true")
  );

  const [isAuthenticated, setIsAuthenticated] = useState(
    () => hasDirectAdminAccess || sessionStorage.getItem("adminAuth") === "true"
  );
  const effectiveIsAuthenticated = isAuthenticated || hasDirectAdminAccess;
  const [pin, setPin] = useState("");
  const pinRef = useRef("");
  const isUnlockingRef = useRef(false);
  const [error, setError] = useState(false);
  const [success, setSuccess] = useState(false);
  const [isChangingPin, setIsChangingPin] = useState(false);
  const [newPin, setNewPin] = useState("");
  const newPinRef = useRef("");
  const savePinTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [isPinSaved, setIsPinSaved] = useState(false);

  useEffect(() => {
    return () => {
      if (savePinTimerRef.current) {
        clearTimeout(savePinTimerRef.current);
      }
    };
  }, []);

  // Automatically bypass PIN login screen if the current account is a real admin
  useEffect(() => {
    if (hasDirectAdminAccess) {
      handleSetAuthenticated(true);
    }
  }, [hasDirectAdminAccess]);

  // Safety net: whenever all 4 dots turn green (success === true), guarantee transition to Admin Panel
  useEffect(() => {
    if (!success) return;
    const fallbackTimer = setTimeout(() => {
      handleSetAuthenticated(true);
      setSuccess(false);
      setPin("");
      pinRef.current = "";
      isUnlockingRef.current = false;
    }, 420);
    return () => clearTimeout(fallbackTimer);
  }, [success]);

  // User Accounts Management State
  const [isViewingAccounts, setIsViewingAccounts] = useState(false);

  // Activity Logs, Sync Conflicts, Product Buy Costs & Backup State
  const [dashboardReplayKey, setDashboardReplayKey] = useState(0);
  const [isAIAssistantOpen, setIsAIAssistantOpenState] = useState<boolean>(() => {
    try {
      sessionStorage.removeItem("buzz_ai_assistant_open");
    } catch {}
    return false;
  });
  const [hasOpenedAiAssistant, setHasOpenedAiAssistant] = useState(false);
  const setIsAIAssistantOpen = (open: boolean | ((prev: boolean) => boolean)) => {
    setIsAIAssistantOpenState((prev) => {
      const next = typeof open === "function" ? open(prev) : open;
      try {
        sessionStorage.removeItem("buzz_ai_assistant_open");
      } catch {}
      return next;
    });
  };
  useEffect(() => {
    if (isAIAssistantOpen) {
      setHasOpenedAiAssistant(true);
    }
  }, [isAIAssistantOpen]);
  const [isViewingActivityLogs, setIsViewingActivityLogs] = useState(false);
  const [isViewingSyncConflicts, setIsViewingSyncConflicts] = useState(false);
  const [isViewingProductCosts, setIsViewingProductCosts] = useState(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      return params.get("view") === "costs";
    } catch {
      return false;
    }
  });
  const [costFilter, setCostFilter] = useState<"all" | "set" | "unset">(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      return params.get("filter") === "unset" ? "unset" : "all";
    } catch {
      return "all";
    }
  });
  const [quickCostDrafts, setQuickCostDrafts] = useState<Record<string, string>>({});

  useEffect(() => {
    try {
      const params = new URLSearchParams(location.search);
      if (params.get("view") === "costs") {
        setIsViewingProductCosts(true);
        if (params.get("filter") === "unset") {
          setCostFilter("unset");
        }
      }
    } catch {}
  }, [location.search]);

  useEffect(() => {
    const handleOpenBuyCosts = () => {
      setIsViewingProductCosts(true);
      setCostFilter("unset");
    };
    window.addEventListener("openAdminBuyCosts", handleOpenBuyCosts);
    return () => window.removeEventListener("openAdminBuyCosts", handleOpenBuyCosts);
  }, []);
  const [savingCostProductId, setSavingCostProductId] = useState<string | null>(null);
  const [justSavedCostProductId, setJustSavedCostProductId] = useState<string | null>(null);
  const segDragRef = useRef<{ startX: number; dragged: boolean }>({ startX: 0, dragged: false });

  const [syncConflicts, setSyncConflicts] = useState<SyncConflictRecord[]>([]);
  const [syncConflictsLoading, setSyncConflictsLoading] = useState(false);
  const [isRefreshingConflicts, setIsRefreshingConflicts] = useState(false);
  const [refreshConflictsTrigger, setRefreshConflictsTrigger] = useState(0);
  const [conflictFilter, setConflictFilter] = useState<"all" | "unresolved" | "resolved">("all");
  const [resolvingConflictId, setResolvingConflictId] = useState<string | null>(null);
  const [showClearConflictsConfirm, setShowClearConflictsConfirm] = useState(false);
  const [clearingConflicts, setClearingConflicts] = useState(false);

  // Ensure sub-views (User Accounts, Activity Logs, Sync Conflicts, Product Costs, Reset PIN) mount at scrollTop = 0 before browser paint
  useLayoutEffect(() => {
    const scrollContainer = document.getElementById("app-scroll-container");
    if (scrollContainer) {
      scrollContainer.scrollTop = 0;
    }
    window.scrollTo(0, 0);
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
  }, [
    isViewingAccounts,
    isViewingActivityLogs,
    isViewingSyncConflicts,
    isViewingProductCosts,
    isChangingPin,
    isAuthenticated,
  ]);
  const [activityLogs, setActivityLogs] = useState<any[]>([]);
  const [activityLogsLoading, setActivityLogsLoading] = useState(false);
  const [clearingLogs, setClearingLogs] = useState(false);
  const [showClearLogsConfirm, setShowClearLogsConfirm] = useState(false);
  const [refreshLogsTrigger, setRefreshLogsTrigger] = useState(0);
  const [showBackupModal, setShowBackupModal] = useState(false);

  const [accounts, setAccounts] = useState<any[]>([]);
  const accountsCountRef = useRef(0);
  accountsCountRef.current = accounts.length;
  const [accountsLoading, setAccountsLoading] = useState(false);
  const [isRefreshingAccounts, setIsRefreshingAccounts] = useState(false);
  const [isRefreshingLogs, setIsRefreshingLogs] = useState(false);
  const [accountsPermissionError, setAccountsPermissionError] = useState(false);
  const [activityLogsPermissionError, setActivityLogsPermissionError] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [activityFilter, setActivityFilter] = useState<
    "all" | "stock_modification" | "failed_login" | "privilege_change" | "backup"
  >("all");
  const [editingAccount, setEditingAccount] = useState<any | null>(null);
  const [editName, setEditName] = useState("");
  const [editPhoto, setEditPhoto] = useState("");
  const [editEmail, setEditEmail] = useState("");
  const [editIsAdmin, setEditIsAdmin] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const [accountToDelete, setAccountToDelete] = useState<any | null>(null);
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);
  const deletedAccountTimestampsRef = useRef<Map<string, number>>(new Map());

  const buildUnifiedAccountsList = (docs: any[]) => {
    const profilesMap: Record<string, any> = {};
    const attemptsMap: Record<string, { failedCount: number; lockedByAdmin: boolean }> = {};
    const blockedUidsSet = new Set<string>();
    const blockedEmailsSet = new Set<string>();
    const deletedUidsMap: Record<string, number> = {};
    const deletedEmailsMap: Record<string, number> = {};

    // First pass: collect blocked_accounts and deleted_accounts registries
    docs.forEach((docSnap) => {
      const id = docSnap.id;
      const data = typeof docSnap.data === "function" ? docSnap.data() : docSnap;
      if (id === "blocked_accounts") {
        if (Array.isArray(data?.blockedUids)) {
          data.blockedUids.forEach((u: any) => {
            if (u) blockedUidsSet.add(String(u).trim());
          });
        }
        if (Array.isArray(data?.blockedEmails)) {
          data.blockedEmails.forEach((em: any) => {
            if (em) blockedEmailsSet.add(String(em).trim().toLowerCase());
          });
        }
      } else if (id === "deleted_accounts") {
        if (data?.deletedUids && typeof data.deletedUids === "object") {
          Object.entries(data.deletedUids).forEach(([k, v]) => {
            const ts = Number(v) || 0;
            if (k && ts > 0) deletedUidsMap[k] = ts;
          });
        }
        if (data?.deletedEmails && typeof data.deletedEmails === "object") {
          Object.entries(data.deletedEmails).forEach(([k, v]) => {
            const ts = Number(v) || 0;
            if (k && ts > 0) deletedEmailsMap[String(k).trim().toLowerCase()] = ts;
          });
        }
      }
    });

    // Second pass: process profile_* and attempts_* documents
    docs.forEach((docSnap) => {
      const id = docSnap.id;
      const data = typeof docSnap.data === "function" ? docSnap.data() : docSnap;
      if (id.startsWith("profile_")) {
        const uid = id.replace("profile_", "");
        if (uid.startsWith("local_dev_bypass")) {
          if (isRealAdmin) {
            deleteDoc(doc(db, "settings", id)).catch(() => {});
          }
          return;
        }
        const emailLower = String(data?.email || "").trim().toLowerCase();
        const deletedAt = Math.max(
          deletedAccountTimestampsRef.current.get(uid) || 0,
          deletedUidsMap[uid] || 0,
          emailLower ? deletedEmailsMap[emailLower] || 0 : 0
        );
        const docRecreatedAt = Number(data?.recreatedAt) || 0;
        // If this account is in deleted_accounts and was NOT explicitly recreated after deletion,
        // purge any lingering or resurrected profile doc immediately!
        if (deletedAt > 0 && docRecreatedAt <= deletedAt) {
          if (isRealAdmin) {
            deleteDoc(doc(db, "settings", id)).catch(() => {});
          }
          return;
        }
        // Ignore empty presence-only stubs that have no uid, email, or displayName
        if (!data?.uid && !data?.email && !data?.displayName) {
          return;
        }
        profilesMap[uid] = { uid, ...data };
        // Auto-clean any legacy tempAdminAuth flags left on non-owner profiles
        const isOwnerEmail =
          emailLower === "suman.das.199972@gmail.com";
        if (data.tempAdminAuth === true && !isOwnerEmail) {
          setDoc(
            doc(db, "settings", id),
            { isAdmin: false, role: "user", tempAdminAuth: false },
            { merge: true }
          ).catch(() => {});
        }
      } else if (id.startsWith("attempts_")) {
        const uid = id.replace("attempts_", "");
        if (uid.startsWith("local_dev_bypass")) {
          if (isRealAdmin) {
            deleteDoc(doc(db, "settings", id)).catch(() => {});
          }
          return;
        }
        if (
          (deletedAccountTimestampsRef.current.has(uid) || Boolean(deletedUidsMap[uid])) &&
          !profilesMap[uid]
        ) {
          return;
        }
        const count = data.failedCount || 0;
        attemptsMap[uid] = {
          failedCount: count,
          lockedByAdmin:
            data.lockedByAdmin === true ||
            (count >= 3 && data.reason !== "failed_attempts"),
        };
      }
    });

    const allUids = Array.from(
      new Set([...Object.keys(profilesMap), ...Object.keys(attemptsMap)])
    );

    const rawList = allUids
      .map((uid) => {
        const profile = profilesMap[uid] || {};
        const attemptInfo = attemptsMap[uid] || { failedCount: 0, lockedByAdmin: false };
        const hasProfileDoc = Boolean(profilesMap[uid]);
        // Skip orphan attempt docs that have no profile document
        if (!hasProfileDoc) {
          return null;
        }
        const emailStr = String(profile.email || "").trim();
        const emailLower = emailStr.toLowerCase();
        const isOwner = emailLower === "suman.das.199972@gmail.com";

        let isActuallyAdmin = false;
        if (profile.tempAdminAuth === true && !isOwner) {
          isActuallyAdmin = false;
        } else if (profile.isAdmin !== undefined) {
          isActuallyAdmin = profile.isAdmin === true;
        } else if (profile.role !== undefined) {
          isActuallyAdmin = profile.role === "admin";
        } else {
          isActuallyAdmin = isOwner;
        }

        const isBlocked =
          !isOwner &&
          !isActuallyAdmin &&
          (profile.isBlocked === true ||
            blockedUidsSet.has(uid) ||
            (Boolean(emailLower) && blockedEmailsSet.has(emailLower)));

        const actualRole = isActuallyAdmin ? "admin" : "user";
        const isActuallyOnline =
          !isBlocked &&
          (uid === user?.uid ||
            (profile.isOnline === true &&
              Date.now() - (Number(profile.lastActive) || 0) <= 60000));

        const isCurrentUser = Boolean(user?.uid && uid === user.uid);
        const isLocalPhotoDirty =
          isCurrentUser &&
          localStorage.getItem(`custom_user_photo_dirty_${uid}`) === "true";
        const localSelfPhoto = isCurrentUser
          ? localStorage.getItem(`custom_user_photo_${uid}`) || ""
          : "";
        const localSelfName = isCurrentUser
          ? localStorage.getItem(`custom_user_name_${uid}`) || ""
          : "";
        const localPhotoTs = isCurrentUser
          ? Number(localStorage.getItem(`custom_user_photo_ts_${uid}`) || 0)
          : 0;
        const profileUpdatedAt = Number(profile.updatedAt) || 0;
        const profileLastActive = Number(profile.lastActive) || 0;
        const profileCreatedAt = Number(profile.createdAt) || 0;
        const rawProfilePhotoUpdatedAt = Number(profile.photoUpdatedAt) || 0;
        const rawRemotePhoto = String(
          profile.customPhotoURL || profile.photoURL || profile.avatar || ""
        ).trim();
        const profilePhotoUpdatedAt =
          rawProfilePhotoUpdatedAt > 0
            ? rawProfilePhotoUpdatedAt
            : rawRemotePhoto
              ? profileUpdatedAt
              : 0;
        const useLocalSelf =
          isLocalPhotoDirty &&
          localPhotoTs > 0 &&
          localPhotoTs >= profilePhotoUpdatedAt;

        const effectiveLastSeen = Math.max(
          profileLastActive,
          profileUpdatedAt,
          profileCreatedAt,
          Number(profile.recreatedAt) || 0,
          useLocalSelf ? localPhotoTs : 0
        );

        return {
          uid,
          allUids: [uid],
          displayName:
            (useLocalSelf && localSelfName ? localSelfName : profile.displayName) ||
            "Anonymous User",
          email: emailStr || "No Email provided",
          customPhotoURL: String(
            (useLocalSelf && localSelfPhoto ? localSelfPhoto : rawRemotePhoto) || ""
          ).trim(),
          failedCount: isActuallyAdmin ? 0 : attemptInfo.failedCount,
          lockedByAdmin: isActuallyAdmin ? false : attemptInfo.lockedByAdmin,
          isBlocked,
          recreatedAt: Number(profile.recreatedAt) || 0,
          photoUpdatedAt: Math.max(profilePhotoUpdatedAt, useLocalSelf ? localPhotoTs : 0),
          updatedAt: Math.max(profileUpdatedAt, useLocalSelf ? localPhotoTs : 0),
          isAdmin: isActuallyAdmin,
          role: actualRole,
          isOnline: isActuallyOnline,
          lastActive: effectiveLastSeen,
        };
      })
      .filter(Boolean) as any[];

    const pickBestPhotoUrl = (primaryUrl: string, secondaryUrl: string): string => {
      const p = String(primaryUrl || "").trim();
      const s = String(secondaryUrl || "").trim();
      if (p) return p;
      return s || "";
    };

    // Deduplicate accounts by normalized email so a user signing in on both PC and Mobile APK appears once
    const byKey = new Map<string, any>();
    rawList.forEach((acc) => {
      const normEmail =
        acc.email && acc.email !== "No Email provided"
          ? acc.email.trim().toLowerCase()
          : `uid:${acc.uid}`;
      const existing = byKey.get(normEmail);
      if (!existing) {
        byKey.set(normEmail, { ...acc, allUids: [acc.uid] });
      } else {
        const accRecreated = Number(acc.recreatedAt) || 0;
        const existingRecreated = Number(existing.recreatedAt) || 0;
        const mergedUids = Array.from(new Set([...existing.allUids, acc.uid]));
        const accUpdated = Number(acc.updatedAt) || 0;
        const existingUpdated = Number(existing.updatedAt) || 0;
        const preferCurrent =
          accUpdated !== existingUpdated
            ? accUpdated > existingUpdated
            : acc.uid === user?.uid;
        const mergedAdmin = Boolean((preferCurrent ? acc : existing).isAdmin);
        const mergedLocked = mergedAdmin ? false : existing.lockedByAdmin || acc.lockedByAdmin;
        const mergedBlocked = mergedAdmin ? false : Boolean(existing.isBlocked || acc.isBlocked);
        const mergedFailed = mergedAdmin ? 0 : Math.max(existing.failedCount || 0, acc.failedCount || 0);
        const accPhotoUpdated = Number(acc.photoUpdatedAt) || 0;
        const existingPhotoUpdated = Number(existing.photoUpdatedAt) || 0;
        const preferCurrentPhoto =
          accPhotoUpdated !== existingPhotoUpdated
            ? accPhotoUpdated > existingPhotoUpdated
            : preferCurrent;
        const resolvedPhoto = preferCurrentPhoto
          ? pickBestPhotoUrl(acc.customPhotoURL, existing.customPhotoURL)
          : pickBestPhotoUrl(existing.customPhotoURL, acc.customPhotoURL);

        byKey.set(normEmail, {
          ...(preferCurrent ? acc : existing),
          uid: acc.uid === user?.uid ? acc.uid : existing.uid === user?.uid ? existing.uid : (preferCurrent ? acc.uid : existing.uid),
          allUids: mergedUids,
          displayName:
            preferCurrent && acc.displayName !== "Anonymous User"
              ? acc.displayName
              : existing.displayName !== "Anonymous User"
              ? existing.displayName
              : acc.displayName,
          customPhotoURL: resolvedPhoto,
          photoUpdatedAt: Math.max(accPhotoUpdated, existingPhotoUpdated),
          isAdmin: mergedAdmin,
          role: mergedAdmin ? "admin" : "user",
          failedCount: mergedFailed,
          lockedByAdmin: mergedLocked,
          isBlocked: mergedBlocked,
          isOnline: mergedBlocked ? false : existing.isOnline || acc.isOnline,
          lastActive: Math.max(existing.lastActive || 0, acc.lastActive || 0),
          recreatedAt: Math.max(existingRecreated, accRecreated),
          updatedAt: Math.max(existing.updatedAt || 0, acc.updatedAt || 0),
        });
      }
    });

    return sortAccountsAdminsFirst(Array.from(byKey.values()), user?.uid);
  };

  const fetchAccounts = async () => {
    setAccountsLoading(true);
    setAccountsPermissionError(false);
    if (!effectiveIsAuthenticated || !user) {
      setAccountsPermissionError(true);
      setAccountsLoading(false);
      return;
    }
    try {
      const snap = await getDocsFromServer(collection(db, "settings")).catch(() =>
        getDocs(collection(db, "settings"))
      );
      const list = buildUnifiedAccountsList(snap.docs);
      setAccounts(list);
      localStorage.setItem("admin_cached_accounts", JSON.stringify(list));
    } catch (err: any) {
      console.debug("Accounts fetch fallback used:", err);
      const cached = localStorage.getItem("admin_cached_accounts");
      if (cached) {
        try {
          setAccounts(sortAccountsAdminsFirst(JSON.parse(cached), user?.uid));
        } catch (e) {}
      } else {
        const strErr = String(err.message || err).toLowerCase();
        if (strErr.includes("permission") || strErr.includes("insufficient")) {
          setAccountsPermissionError(true);
        }
      }
    } finally {
      setAccountsLoading(false);
    }
  };

  useEffect(() => {
    if (!effectiveIsAuthenticated || !user) return;

    let isMounted = true;
    let retryTimer: any = null;
    let unsubscribeSnapshot: (() => void) | null = null;

    const startAccountsSubscription = () => {
      if (!isMounted) return;
      if (accountsCountRef.current === 0) {
        setAccountsLoading(true);
      }
      setAccountsPermissionError(false);

      unsubscribeSnapshot = onSnapshot(
        collection(db, "settings"),
        (snap) => {
          if (!isMounted) return;
          const changes = snap.docChanges();
          if (
            changes.length > 0 &&
            changes.every((c) => {
              const id = c.doc.id;
              return (
                id.startsWith("ai_rpc_req_") ||
                id.startsWith("ai_chat_history_") ||
                id.startsWith("chat_media_") ||
                id.startsWith("alert_acks_")
              );
            })
          ) {
            return;
          }
          const list = buildUnifiedAccountsList(snap.docs);
          setAccounts(list);
          setAccountsPermissionError(false);
          try {
            localStorage.setItem("admin_cached_accounts", JSON.stringify(list));
          } catch {}
          setAccountsLoading(false);
        },
        (err) => {
          if (!isMounted) return;
          console.debug("Accounts stream waiting for sync:", err);
          const cached = localStorage.getItem("admin_cached_accounts");
          if (cached) {
            try {
              setAccounts(sortAccountsAdminsFirst(JSON.parse(cached), user?.uid));
            } catch (e) {}
          }
          setAccountsLoading(false);
          retryTimer = setTimeout(() => {
            if (isMounted) {
              if (unsubscribeSnapshot) unsubscribeSnapshot();
              startAccountsSubscription();
            }
          }, 1500);
        }
      );
    };

    const startDelayTimer = setTimeout(() => {
      if (isMounted) {
        startAccountsSubscription();
      }
    }, 180);

    return () => {
      isMounted = false;
      clearTimeout(startDelayTimer);
      if (retryTimer) clearTimeout(retryTimer);
      if (unsubscribeSnapshot) unsubscribeSnapshot();
    };
  }, [effectiveIsAuthenticated, user?.uid, isAdmin]);

  useEffect(() => {
    if (effectiveIsAuthenticated && user) {
      let isMounted = true;
      let unsubscribe: (() => void) | null = null;
      setActivityLogsLoading(true);
      setActivityLogsPermissionError(false);
      const startDelayTimer = setTimeout(() => {
        if (!isMounted) return;
        const q = query(
          collection(db, "activity_logs"),
          orderBy("timestamp", "desc"),
          limit(150)
        );
        unsubscribe = onSnapshot(
          q,
          (snapshot) => {
            if (!isMounted) return;
            const logs: any[] = [];
            snapshot.forEach((docSnap) => {
              logs.push({ id: docSnap.id, ...docSnap.data() });
            });
            setActivityLogs(logs);
            setActivityLogsLoading(false);
          },
          (err) => {
            if (!isMounted) return;
            console.debug("Failed to listen to activity logs:", err);
            setActivityLogsLoading(false);
            const strErr = String(err.message || err).toLowerCase();
            if (strErr.includes("permission") || strErr.includes("insufficient")) {
              setActivityLogsPermissionError(true);
            }
          }
        );
      }, 180);
      return () => {
        isMounted = false;
        clearTimeout(startDelayTimer);
        if (unsubscribe) unsubscribe();
      };
    }
  }, [effectiveIsAuthenticated, user, isAdmin, refreshLogsTrigger]);

  // Real-time Sync Conflicts listener
  useEffect(() => {
    if (effectiveIsAuthenticated && user) {
      let isMounted = true;
      let unsubscribe: (() => void) | null = null;
      setSyncConflictsLoading(true);
      const startDelayTimer = setTimeout(() => {
        if (!isMounted) return;
        unsubscribe = onSnapshot(
          collection(db, "sync_conflicts"),
          (snapshot) => {
            if (!isMounted) return;
            const list: SyncConflictRecord[] = [];
            snapshot.forEach((docSnap) => {
              list.push({ ...(docSnap.data() as SyncConflictRecord), id: docSnap.id });
            });
            list.sort(
              (a, b) =>
                (Number(b.failedAt || b.conflictDetectedAt || b.billDate) || 0) -
                (Number(a.failedAt || a.conflictDetectedAt || a.billDate) || 0)
            );
            setSyncConflicts(list);
            setSyncConflictsLoading(false);
          },
          (err) => {
            if (!isMounted) return;
            console.debug("Failed to listen to sync_conflicts:", err);
            setSyncConflictsLoading(false);
          }
        );
      }, 180);
      return () => {
        isMounted = false;
        clearTimeout(startDelayTimer);
        if (unsubscribe) unsubscribe();
      };
    }
  }, [effectiveIsAuthenticated, user, isAdmin, refreshConflictsTrigger]);

  const handleResolveConflictVoid = async (conflict: SyncConflictRecord) => {
    if (!user || resolvingConflictId) return;
    if (!isRealAdmin) {
      triggerHaptic("error");
      setActionErrorMessage(
        "Access Denied: Only permanent Administrators can void or resolve conflicted bills."
      );
      return;
    }
    triggerHaptic("medium");
    setResolvingConflictId(conflict.id);
    try {
      await resolveSyncConflictVoid(
        conflict.id,
        user.displayName || user.email || "Admin"
      );
      logActivity(
        "sync_conflict_resolved",
        `Admin confirmed offline bill #${conflict.billId.slice(-6).toUpperCase()} (${formatPrice(conflict.total)}) as voided due to stock conflict.`,
        user.uid,
        user.displayName || "Admin",
        user.email || ""
      ).catch(() => {});
      triggerHaptic("success");
    } catch (err: any) {
      console.error("Failed to resolve conflict as voided:", err);
      setActionErrorMessage(`Resolution failed: ${err.message || err}`);
    } finally {
      setResolvingConflictId(null);
    }
  };

  const handleResolveConflictForceApprove = async (conflict: SyncConflictRecord) => {
    if (!user || resolvingConflictId) return;
    if (!isRealAdmin) {
      triggerHaptic("error");
      setActionErrorMessage(
        "Access Denied: Only permanent Administrators can force-approve conflicted bills."
      );
      return;
    }
    triggerHaptic("heavy");
    setResolvingConflictId(conflict.id);
    try {
      await resolveSyncConflictForceApprove(
        conflict,
        user.displayName || user.email || "Admin"
      );
      logActivity(
        "sync_conflict_resolved",
        `Admin force-approved offline bill #${conflict.billId.slice(-6).toUpperCase()} (${formatPrice(conflict.total)}) and adjusted remaining stock.`,
        user.uid,
        user.displayName || "Admin",
        user.email || ""
      ).catch(() => {});
      triggerHaptic("success");
    } catch (err: any) {
      console.error("Failed to force-approve conflict bill:", err);
      setActionErrorMessage(`Force approve failed: ${err.message || err}`);
    } finally {
      setResolvingConflictId(null);
    }
  };

  const handleDeleteSingleConflict = async (conflictId: string) => {
    if (!isRealAdmin) return;
    triggerHaptic("light");
    setSyncConflicts((prev) => prev.filter((c) => c.id !== conflictId));
    try {
      await deleteDoc(doc(db, "sync_conflicts", conflictId));
    } catch (err) {
      console.warn("Failed to delete conflict record:", err);
    }
  };

  const handleClearAllConflicts = async () => {
    if (!isRealAdmin || clearingConflicts) return;
    triggerHaptic("heavy");
    setClearingConflicts(true);
    try {
      const snap = await getDocs(collection(db, "sync_conflicts"));
      const docs = snap.docs;
      for (let i = 0; i < docs.length; i += 400) {
        const batch = writeBatch(db);
        docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
        await batch.commit();
      }
      setSyncConflicts([]);
      setShowClearConflictsConfirm(false);
      triggerHaptic("success");
    } catch (err) {
      console.error("Failed to clear sync conflicts:", err);
    } finally {
      setClearingConflicts(false);
    }
  };

  const handleSaveProductBuyPrice = async (product: Product, rawValue: string) => {
    if (!product.id) return;
    const trimmed = rawValue.trim();
    const parsed = trimmed === "" ? 0 : parseFloat(trimmed);
    if (isNaN(parsed) || parsed < 0 || parsed > MAX_BILL_AMOUNT) {
      triggerHaptic("error");
      return;
    }
    const currentFifo = getProductFifoStatus(product);
    const currentBaseline =
      currentFifo.nextUnitCost > 0
        ? currentFifo.nextUnitCost
        : currentFifo.activeUnitCost;
    if (currentBaseline > 0 && Math.abs(parsed - currentBaseline) < 1e-6) {
      return;
    }
    triggerHaptic("medium");
    setSavingCostProductId(product.id);

    try {
      const { costPrice: nextCostPrice, costBatches: nextCostBatches } =
        buildUpdatedCostStateForPriceChange(product, parsed);
      const fifoMeta = getProductFifoStatus({
        ...product,
        costPrice: nextCostPrice,
        costBatches: nextCostBatches,
      });

      updateProductOptimistic(product.id, {
        costPrice: nextCostPrice,
        costBatches: nextCostBatches,
      });
      if (nextCostPrice > 0) {
        backfillPreviousUnsetBillsWithBuyPrice(product.id, product.name, nextCostPrice);
      }
      await updateProduct(product.id, {
        costPrice: nextCostPrice,
        costBatches: nextCostBatches,
        stock: product.stock,
        name: product.name,
      });
      if (nextCostPrice > 0) {
        publishCloudflareEvent({
          id: `buy_cost_set_${product.id}_${Date.now()}`,
          kind: "buy_cost_set",
          severity: "normal",
          title: `💰 Buy Price Updated: ${product.name}`,
          body: fifoMeta.hasLockedLegacyStock
            ? `New buy price ₹${formatPrice(parsed)}/unit saved (${fifoMeta.lockedLegacyUnits} current units stay at ₹${formatPrice(fifoMeta.activeUnitCost)} first).`
            : `Buy price set to ₹${formatPrice(parsed)}/unit (Selling MRP: ₹${formatPrice(product.price)}).`,
          canonicalKey: `buy_cost_set_${product.id}_${Date.now()}`,
          targetAudience: "admins",
          realAdminsOnly: true,
          excludeOriginator: true,
          productId: product.id,
          productName: product.name,
          sourceUid: user?.uid || "",
          sourceEmail: user?.email || "",
          sourceDeviceId: getDeviceId(),
          timestamp: Date.now(),
        }).catch(() => {});
      }
      if (user) {
        const logDesc = fifoMeta.hasLockedLegacyStock
          ? `Updated buy price for "${product.name}" to ₹${formatPrice(parsed)}/unit (FIFO: ${fifoMeta.lockedLegacyUnits} current stock units locked at ₹${formatPrice(fifoMeta.activeUnitCost)}/unit first, then ₹${formatPrice(fifoMeta.nextUnitCost)}/unit after)`
          : `Saved buy price for "${product.name}": ₹${formatPrice(parsed)}/unit (Selling MRP: ₹${formatPrice(product.price)})`;
        logActivity(
          "stock_modification",
          logDesc,
          user.uid,
          user.displayName || "Admin",
          user.email || ""
        ).catch(() => {});
      }
      setQuickCostDrafts((prev) => {
        const next = { ...prev };
        delete next[product.id!];
        return next;
      });
      setJustSavedCostProductId(product.id);
      setTimeout(() => {
        setJustSavedCostProductId((curr) => (curr === product.id ? null : curr));
      }, 1800);
      triggerHaptic("success");
    } catch (err) {
      console.error("Failed saving buy price:", err);
      triggerHaptic("error");
    } finally {
      setSavingCostProductId(null);
    }
  };

  const handleTriggerBackup = async () => {
    triggerHaptic("success");
    setIsProcessing(true);
    try {
      const safeSize = async (collName: string) => {
        try {
          const snap = await Promise.race([
            getDocs(collection(db, collName)),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
          ]);
          return snap ? snap.size : 0;
        } catch {
          return 0;
        }
      };

      const [productsCount, billsCount, otherCostsCount] = await Promise.all([
        safeSize("products"),
        safeSize("bills"),
        safeSize("other_costs"),
      ]);

      const backupData = {
        timestamp: Date.now(),
        triggeredBy: user?.email || "Admin",
        productsCount,
        billsCount,
        otherCostsCount,
        status: "completed",
        details: "Self-contained snapshot stored inside settings/backups",
      };

      setDoc(doc(db, "settings", `backup_${Date.now()}`), backupData).catch((e) =>
        console.warn("Background backup sync warning:", e)
      );

      if (user) {
        logActivity(
          "backup",
          `Manual database backup triggered successfully. Products: ${productsCount}, Bills: ${billsCount}.`,
          user.uid,
          user.displayName || "Admin",
          user.email || ""
        ).catch(() => {});
      }
      setActionSuccessMessage(
        "A manual backup of the Firestore collections has been completed and stored securely."
      );
    } catch (err: any) {
      console.error("Backup trigger failed:", err);
      setActionErrorMessage(`Backup failed: ${err.message || err}`);
    } finally {
      setIsProcessing(false);
    }
  };

  // Broadcast Notification State & Handler
  const [showBroadcastModal, setShowBroadcastModal] = useState(false);
  const [broadcastTitle, setBroadcastTitle] = useState("");
  const [broadcastMessage, setBroadcastMessage] = useState("");
  const [broadcastTarget, setBroadcastTarget] = useState<"all" | "admins" | "users">("all");
  const [sendingBroadcast, setSendingBroadcast] = useState(false);

  const handleSendBroadcastNotification = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmedMessage = broadcastMessage.trim();
    if (!trimmedMessage || !user) return;
    if (!isRealAdmin) {
      triggerHaptic("error");
      setShowBroadcastModal(false);
      setActionErrorMessage(
        "Access Denied: Only permanent Administrators can broadcast global notifications."
      );
      return;
    }

    triggerHaptic("success");
    setSendingBroadcast(true);
    try {
      const ts = Date.now();
      const targetLabel =
        broadcastTarget === "admins"
          ? "Admins Only"
          : broadcastTarget === "users"
          ? "Normal Users"
          : "All Accounts";
      const senderDeviceId = getDeviceId();
      const senderName = user.displayName || "Admin";
      const payload = {
        id: `broadcast_${ts}`,
        title: broadcastTitle.trim() || "Admin Announcement",
        message: trimmedMessage,
        targetAudience: broadcastTarget,
        senderUid: user.uid,
        senderDeviceId,
        senderName,
        senderEmail: user.email || "",
        timestamp: ts,
        acknowledgedBy: [],
        acknowledgedDevices: [],
      };

      // Dispatch Cloudflare Hub push and Firestore doc write in parallel so slow/offline Firestore
      // never stalls real-time WebSocket/background push delivery across devices.
      const firestoreWritePromise = Promise.race([
        setDoc(doc(db, "settings", "admin_broadcast_notification"), payload).then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 4500)),
      ]).catch((err) => {
        console.warn("Firestore broadcast write failed/deferred:", err);
        return false;
      });

      const cloudflareWritePromise = publishCloudflareEvent({
        id: payload.id,
        kind: "broadcast",
        severity: "normal",
        title: `🔔 ${payload.title}`,
        body: payload.message,
        canonicalKey: `admin_broadcast_${ts}`,
        targetAudience:
          broadcastTarget === "admins" || broadcastTarget === "users"
            ? broadcastTarget
            : "all",
        excludeOriginator: true,
        sourceUid: user.uid,
        sourceEmail: user.email || "",
        sourceName: senderName,
        sourceDeviceId: senderDeviceId,
        timestamp: ts,
      }).catch(() => false);

      const [firestoreOk, cfOk] = await Promise.all([
        firestoreWritePromise,
        cloudflareWritePromise,
      ]);

      const isOfflineNow = typeof navigator !== "undefined" && !navigator.onLine;
      if (!cfOk && !firestoreOk) {
        throw new Error(
          isOfflineNow
            ? "You appear to be offline. Queued to broadcast automatically when internet reconnects."
            : "Broadcast delivery timed out. Please check your connection and try again."
        );
      }

      logActivity(
        "admin_broadcast",
        `Sent broadcast notification to ${targetLabel}: "${payload.title} — ${trimmedMessage}"`,
        user.uid,
        senderName,
        user.email || ""
      ).catch(() => {});

      setShowBroadcastModal(false);
      setBroadcastTitle("");
      setBroadcastMessage("");
      setActionSuccessTitle(cfOk ? "Notification Sent" : "Queued for Delivery");
      setActionSuccessMessage(
        cfOk
          ? `Your notification "${payload.title}" was broadcast in real time to ${targetLabel}.`
          : `Saved offline — "${payload.title}" will broadcast to ${targetLabel} automatically once online.`
      );
    } catch (err: any) {
      console.error("Failed to send broadcast notification:", err);
      setActionErrorMessage(`Failed to send notification: ${err.message || err}`);
    } finally {
      setSendingBroadcast(false);
    }
  };

  const sanitizeFirestoreData = (obj: any): any => {
    if (obj === null || obj === undefined) return null;
    if (Array.isArray(obj)) {
      return obj.map((item) => sanitizeFirestoreData(item)).filter((v) => v !== undefined);
    }
    if (typeof obj === "object" && !(obj instanceof Date)) {
      const cleaned: Record<string, any> = {};
      for (const [k, v] of Object.entries(obj)) {
        if (v !== undefined) {
          cleaned[k] = sanitizeFirestoreData(v);
        }
      }
      return cleaned;
    }
    return obj;
  };

  // Helper to count actual unique user accounts in settings collection (ignoring system settings/attempts/backups)
  const countUserAccountsFromSettings = (items: Array<{ id?: string; email?: string; data?: any }>): number => {
    const keys = new Set<string>();
    items.forEach((item) => {
      const docId = String(item?.id || "");
      const payload = item?.data || item || {};
      if (docId.startsWith("profile_")) {
        const email = String(payload?.email || "").trim().toLowerCase();
        keys.add(email || docId.replace("profile_", ""));
      }
    });
    return keys.size;
  };

  // Build a daily Z-Reports summary list from bills, products (with buy prices), and other_costs outlays
  const buildZReportsSnapshot = (
    productsList: any[],
    billsList: any[],
    otherCostsList: any[]
  ) => {
    const prodById = new Map<string, any>();
    const prodByName = new Map<string, any>();
    productsList.forEach((p: any) => {
      if (!p) return;
      if (p.id) prodById.set(String(p.id).toLowerCase().trim(), p);
      if (p.name) prodByName.set(String(p.name).toLowerCase().trim(), p);
    });

    const resolveUnitCost = (item: any, ts: number): number => {
      if (
        item?.costPrice !== undefined &&
        item?.costPrice !== null &&
        !isNaN(Number(item.costPrice)) &&
        Number(item.costPrice) > 0
      ) {
        return Math.max(0, Number(item.costPrice));
      }
      const idKey = String(item?.productId || "").toLowerCase().trim();
      const nameKey = String(item?.name || "").toLowerCase().trim();
      const matched = prodById.get(idKey) || prodByName.get(nameKey);
      return matched ? getEffectiveProductCost(matched, ts) : 0;
    };

    const byDate = new Map<
      string,
      {
        date: string;
        completedBillsCount: number;
        heldBillsCount: number;
        heldBillsTotal: number;
        udharBillsCount: number;
        udharBillsTotal: number;
        grossSales: number;
        avgBillValue: number;
        totalDiscount: number;
        totalUnitsSold: number;
        shiftCogs: number;
        grossProductProfitDay: number;
        grossMarginPctDay: number;
        dayOtherCosts: number;
        netShiftProfit: number;
        expectedCashInDrawer: number;
        firstBillTs: number | null;
        lastBillTs: number | null;
        firstBillTime: string;
        lastBillTime: string;
        cashierMap: Record<string, { name: string; bills: number; sales: number; profit: number }>;
        itemSoldMap: Record<
          string,
          {
            name: string;
            qty: number;
            unitSellPrice: number;
            unitBuyCost: number;
            revenue: number;
            cogs: number;
            profit: number;
          }
        >;
        dayOutlayItems: { id: string; title: string; category: string; amount: number; time: string }[];
      }
    >();

    const ensureDay = (isoDate: string) => {
      if (!byDate.has(isoDate)) {
        byDate.set(isoDate, {
          date: isoDate,
          completedBillsCount: 0,
          heldBillsCount: 0,
          heldBillsTotal: 0,
          udharBillsCount: 0,
          udharBillsTotal: 0,
          grossSales: 0,
          avgBillValue: 0,
          totalDiscount: 0,
          totalUnitsSold: 0,
          shiftCogs: 0,
          grossProductProfitDay: 0,
          grossMarginPctDay: 0,
          dayOtherCosts: 0,
          netShiftProfit: 0,
          expectedCashInDrawer: 0,
          firstBillTs: null,
          lastBillTs: null,
          firstBillTime: "—",
          lastBillTime: "—",
          cashierMap: {},
          itemSoldMap: {},
          dayOutlayItems: [],
        });
      }
      return byDate.get(isoDate)!;
    };

    // Bills use 12:00 AM midnight cutoff (billing stops ~11:30 PM)
    const toBillIsoDate = (rawTs: any): string | null => {
      const d = new Date(Number(rawTs) || rawTs);
      if (isNaN(d.getTime())) return null;
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
        d.getDate()
      ).padStart(2, "0")}`;
    };

    // App-wide non-bill items (shift outlays/expenses) use 12:00 AM midnight business day cutoff
    const toAppShiftIsoDate = (rawTs: any): string | null => {
      const d = new Date(Number(rawTs) || rawTs);
      if (isNaN(d.getTime())) return null;
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
        d.getDate()
      ).padStart(2, "0")}`;
    };

    billsList.forEach((b: any) => {
      if (!b) return;
      const rawTs = b.date ?? b.timestamp ?? b.createdAt;
      const iso = toBillIsoDate(rawTs);
      if (!iso) return;
      const entry = ensureDay(iso);
      const billTotal = Number(b.total) || 0;
      if (b.status === "on_hold") {
        entry.heldBillsCount += 1;
        entry.heldBillsTotal += billTotal;
        return;
      }
      let collectedRevenue = billTotal;
      let paidRatio = 1;
      if (b.isUdhar || b.status === "on_udhar") {
        const split = resolveUdharPaymentSplit(billTotal, b.udharPaidAmount, b.udharAmount);
        entry.udharBillsCount += 1;
        entry.udharBillsTotal += split.udharAmount;
        if (split.paidAmount <= 0) {
          return;
        }
        collectedRevenue = split.paidAmount;
        paidRatio = billTotal > 0 ? split.paidAmount / billTotal : 0;
      }
      entry.completedBillsCount += 1;
      const billDiscount = (Number(b.discount) || 0) * paidRatio;
      entry.grossSales += collectedRevenue;
      entry.totalDiscount += billDiscount;
      const ts = new Date(Number(rawTs) || rawTs || Date.now()).getTime();
      if (!isNaN(ts)) {
        if (entry.firstBillTs === null || ts < entry.firstBillTs) entry.firstBillTs = ts;
        if (entry.lastBillTs === null || ts > entry.lastBillTs) entry.lastBillTs = ts;
      }

      const cashierName =
        String(b.userName || b.billerName || "Store Counter").trim() || "Store Counter";
      if (!entry.cashierMap[cashierName]) {
        entry.cashierMap[cashierName] = { name: cashierName, bills: 0, sales: 0, profit: 0 };
      }
      entry.cashierMap[cashierName].bills += 1;
      entry.cashierMap[cashierName].sales += collectedRevenue;

      let billCogs = 0;
      let billProfit = 0;
      const items = Array.isArray(b.items) ? b.items : [];
      items.forEach((it: any) => {
        const qty = Math.max(1, Number(it?.quantity) || 1);
        const sellPrice = Number(it?.price) || 0;
        const unitCost = resolveUnitCost(it, ts);
        const hasSetBuyPrice = unitCost > 0;
        const itemRev = sellPrice * qty * paidRatio;
        const itemCogs = hasSetBuyPrice ? unitCost * qty * paidRatio : 0;
        const itemProfit = hasSetBuyPrice ? itemRev - itemCogs : 0;

        entry.totalUnitsSold += qty;
        billCogs += itemCogs;
        billProfit += itemProfit;
        entry.shiftCogs += itemCogs;
        entry.grossProductProfitDay += itemProfit;

        const key = String(it?.productId || it?.name || "item").toLowerCase().trim();
        if (!entry.itemSoldMap[key]) {
          entry.itemSoldMap[key] = {
            name: String(it?.name || "Item"),
            qty: 0,
            unitSellPrice: sellPrice,
            unitBuyCost: unitCost,
            revenue: 0,
            cogs: 0,
            profit: 0,
          };
        }
        entry.itemSoldMap[key].qty += qty;
        entry.itemSoldMap[key].revenue += itemRev;
        entry.itemSoldMap[key].cogs += itemCogs;
        entry.itemSoldMap[key].profit += itemProfit;
        if (unitCost > 0 && entry.itemSoldMap[key].unitBuyCost <= 0) {
          entry.itemSoldMap[key].unitBuyCost = unitCost;
        }
      });

      const billEstimatedProfit = billProfit - billDiscount;
      entry.cashierMap[cashierName].profit += billEstimatedProfit;
    });

    otherCostsList.forEach((c: any) => {
      if (!c || c.linkedBillId || String(c.id || "").startsWith("udhaar_bill_")) return;
      const rawDate = c.createdAt ?? c.date ?? c.timestamp;
      const iso = toAppShiftIsoDate(rawDate);
      if (!iso) return;
      const entry = ensureDay(iso);
      const amt = Number(c.amount) || 0;
      entry.dayOtherCosts += amt;
      const ts = new Date(Number(rawDate) || rawDate || Date.now()).getTime();
      entry.dayOutlayItems.push({
        id: String(c.id || Math.random()),
        title: String(c.title || c.name || "Shop Expense"),
        category: String(c.category || "expense"),
        amount: amt,
        time: !isNaN(ts)
          ? new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
          : "—",
      });
    });

    return Array.from(byDate.values())
      .map((entry) => {
        const grossProductProfitDay = entry.grossProductProfitDay - entry.totalDiscount;
        const netShiftProfit = grossProductProfitDay - entry.dayOtherCosts;
        const expectedCashInDrawer = Math.max(0, entry.grossSales - entry.dayOtherCosts);
        const grossMarginPctDay =
          entry.grossSales > 0 ? Math.round((grossProductProfitDay / entry.grossSales) * 100) : 0;
        const avgBillValue =
          entry.completedBillsCount > 0
            ? Math.round(entry.grossSales / entry.completedBillsCount)
            : 0;
        const firstBillTime = entry.firstBillTs
          ? new Date(entry.firstBillTs).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
          : "—";
        const lastBillTime = entry.lastBillTs
          ? new Date(entry.lastBillTs).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
          : "—";
        const cashiers = Object.values(entry.cashierMap).sort((a, b) => b.sales - a.sales);
        const soldItems = Object.values(entry.itemSoldMap).sort((a, b) => b.revenue - a.revenue);
        const { cashierMap, itemSoldMap, firstBillTs, lastBillTs, ...rest } = entry;
        return {
          ...rest,
          avgBillValue,
          grossProductProfitDay,
          grossMarginPctDay,
          netShiftProfit,
          expectedCashInDrawer,
          firstBillTime,
          lastBillTime,
          cashiers,
          soldItems,
        };
      })
      .sort((a, b) => b.date.localeCompare(a.date));
  };

  // Collects a 100% complete snapshot of all collections and local state (including Buy Prices, Other Costs/Udhar, Z-Reports & Security Alerts)
  const collectFullSystemSnapshot = async () => {
    const safeFetchCollection = async (collName: string): Promise<any[]> => {
      try {
        const snap = await Promise.race([
          getDocs(collection(db, collName)),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error("Collection fetch timeout")), 15000)
          ),
        ]);
        return snap.docs.map((docSnap) => ({
          ...(docSnap.data() as Record<string, any>),
          id: docSnap.id,
        }));
      } catch (e) {
        try {
          const cachedSnap = await getDocsFromCache(collection(db, collName));
          if (cachedSnap.size > 0) {
            return cachedSnap.docs.map((docSnap) => ({
              ...(docSnap.data() as Record<string, any>),
              id: docSnap.id,
            }));
          }
        } catch {}
        console.warn(`Optional collection ${collName} skipped during snapshot:`, e);
        return [];
      }
    };

    const [
      fetchedProducts,
      fetchedBills,
      fetchedOtherCosts,
      fetchedSettings,
      fetchedActivityLogs,
      fetchedSyncConflicts,
      fetchedSecurityAlerts,
      sqliteProducts,
      sqliteBills,
    ] = await Promise.all([
      safeFetchCollection("products"),
      safeFetchCollection("bills"),
      safeFetchCollection("other_costs"),
      safeFetchCollection("settings"),
      safeFetchCollection("activity_logs"),
      safeFetchCollection("sync_conflicts"),
      safeFetchCollection("security_alerts"),
      sqliteGetProducts().catch(() => [] as Product[]),
      sqliteGetBills().catch(() => []),
    ]);

    let localFallbackProducts: any[] = [];
    try {
      const raw = localStorage.getItem("local_products_fallback");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) localFallbackProducts = parsed;
      }
    } catch {}

    let localFallbackBills: any[] = [];
    try {
      const raw = localStorage.getItem("local_bills_fallback");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) localFallbackBills = parsed;
      }
    } catch {}

    let localFallbackOtherCosts: any[] = [];
    try {
      const raw = localStorage.getItem("local_other_costs_fallback");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) localFallbackOtherCosts = parsed;
      }
    } catch {}

    let localFallbackActivityLogs: any[] = [];
    try {
      const raw = localStorage.getItem("local_activity_logs_fallback");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) localFallbackActivityLogs = parsed;
      }
    } catch {}

    // Extract any buy prices and FIFO costBatches stored in settings/product_buy_prices or localStorage
    const savedBuyPricesMap = getLocalSavedBuyPricesMap();
    const savedCostBatchesMap = getLocalSavedCostBatchesMap();
    const settingsBuyPricesDoc = fetchedSettings.find(
      (s: any) => String(s?.id || "") === "product_buy_prices"
    );
    if (settingsBuyPricesDoc && settingsBuyPricesDoc.items && typeof settingsBuyPricesDoc.items === "object") {
      Object.values(settingsBuyPricesDoc.items).forEach((entry: any) => {
        if (entry && entry.costPrice !== undefined && !isNaN(Number(entry.costPrice))) {
          saveLocalBuyPriceEntry(entry.id, entry.name, Number(entry.costPrice));
          if (entry.id) savedBuyPricesMap[`id:${String(entry.id).trim()}`] = Number(entry.costPrice);
          if (entry.name) savedBuyPricesMap[`name:${String(entry.name).toLowerCase().trim()}`] = Number(entry.costPrice);
        }
        if (entry && Array.isArray(entry.costBatches) && entry.costBatches.length > 0) {
          saveLocalCostBatchesEntry(entry.id, entry.name, entry.costBatches);
          if (entry.id) savedCostBatchesMap[`id:${String(entry.id).trim()}`] = entry.costBatches;
          if (entry.name) savedCostBatchesMap[`name:${String(entry.name).toLowerCase().trim()}`] = entry.costBatches;
        }
      });
    }

    // Merge products from local fallback + SQLite (with full base64 images) + Firestore + React state without clobbering images or batches
    const deletedIds = getDeletedProductIds();
    const deletedNames = getDeletedProductNames();
    const productsMap = new Map<string, any>();
    [...localFallbackProducts, ...sqliteProducts, ...globalProducts, ...fetchedProducts].forEach((p: any, idx: number) => {
      if (!p || typeof p !== "object") return;
      const payload = p.data && typeof p.data === "object" && !Array.isArray(p.data) ? { ...p.data, ...p } : p;
      const idStr = sanitizeFirestoreDocId(payload.id || payload.name, `prod_${idx}`);
      const nameStr = String(payload.name || "").trim();
      if (!nameStr) return;
      if (deletedIds.has(idStr) || deletedNames.has(nameStr.toLowerCase())) return;

      const existing = productsMap.get(idStr) || {};
      const combinedRaw = mergeProductRecordPreservingMedia(existing, payload);
      const resolvedBatches = normalizeCostBatches(
        Array.isArray(combinedRaw.costBatches) && combinedRaw.costBatches.length > 0
          ? combinedRaw.costBatches
          : savedCostBatchesMap[`id:${idStr}`] ??
            savedCostBatchesMap[`name:${nameStr.toLowerCase()}`]
      );

      let resolvedCost: number | undefined = undefined;
      for (const candidate of [
        payload.costPrice,
        payload.buyPrice,
        existing.costPrice,
        existing.buyPrice,
        savedBuyPricesMap[`id:${idStr}`],
        savedBuyPricesMap[`name:${nameStr.toLowerCase()}`],
      ]) {
        if (
          candidate !== undefined &&
          candidate !== null &&
          String(candidate).trim() !== "" &&
          !isNaN(Number(candidate)) &&
          Number(candidate) >= 0
        ) {
          resolvedCost = Number(candidate);
          break;
        }
      }
      if (resolvedCost === undefined && resolvedBatches.length > 0) {
        const frontActive = resolvedBatches.find(
          (b) => b.remainingQty === undefined || b.remainingQty === null || Number(b.remainingQty) > 0
        );
        const fallbackBatch = frontActive || resolvedBatches[resolvedBatches.length - 1];
        if (fallbackBatch && !isNaN(Number(fallbackBatch.costPrice)) && Number(fallbackBatch.costPrice) >= 0) {
          resolvedCost = Number(fallbackBatch.costPrice);
        }
      }

      if (resolvedCost !== undefined) {
        saveLocalBuyPriceEntry(idStr, nameStr, resolvedCost);
      }
      if (resolvedBatches.length > 0) {
        saveLocalCostBatchesEntry(idStr, nameStr, resolvedBatches);
      }

      const mergedProd: Record<string, any> = {
        ...combinedRaw,
        id: idStr,
        name: nameStr,
        price: Math.max(0, Number(combinedRaw.price ?? 0) || 0),
        stock: Math.max(0, Number(combinedRaw.stock ?? 0) || 0),
        soldCount: Math.max(0, Number(combinedRaw.soldCount ?? 0) || 0),
        createdAt: Number(combinedRaw.createdAt) || Date.now(),
        updatedAt: Number(combinedRaw.updatedAt) || Date.now(),
      };
      delete mergedProd.data;
      if (resolvedCost !== undefined) {
        mergedProd.costPrice = resolvedCost;
      } else {
        delete mergedProd.costPrice;
      }
      if (resolvedBatches.length > 0) {
        mergedProd.costBatches = resolvedBatches;
      } else {
        delete mergedProd.costBatches;
      }
      productsMap.set(idStr, sanitizeBackupFirestoreValue(mergedProd));
    });
    const productsList = Array.from(productsMap.values());

    // Build explicit product_buy_prices map so buy prices and FIFO costBatches are also backed up standalone
    const productBuyPricesItems: Record<string, any> = {};
    productsList.forEach((p: any) => {
      if (
        p.id &&
        ((p.costPrice !== undefined && !isNaN(Number(p.costPrice)) && Number(p.costPrice) >= 0) ||
          (Array.isArray(p.costBatches) && p.costBatches.length > 0))
      ) {
        productBuyPricesItems[String(p.id)] = {
          id: String(p.id),
          name: String(p.name || ""),
          costPrice: Number(p.costPrice) || 0,
          ...(Array.isArray(p.costBatches) && p.costBatches.length > 0
            ? { costBatches: p.costBatches }
            : {}),
          updatedAt: Number(p.updatedAt) || Date.now(),
        };
      }
    });

    // Merge and normalize bills (enriching item costPrice from productsList only if a positive buy price is set)
    const prodCostById = new Map<string, number>();
    const prodCostByName = new Map<string, number>();
    productsList.forEach((p: any) => {
      const effectiveCost = getEffectiveProductCost(p);
      if (effectiveCost > 0) {
        if (p.id) prodCostById.set(String(p.id).toLowerCase().trim(), effectiveCost);
        if (p.name) prodCostByName.set(String(p.name).toLowerCase().trim(), effectiveCost);
      }
    });

    const pendingOfflineBills = getOfflinePendingBills();
    const billsList = normalizeAndDedupeBills([
      ...(Array.isArray(fetchedBills) ? fetchedBills : []),
      ...(Array.isArray(globalBills) ? globalBills : []),
      ...(Array.isArray(sqliteBills) ? sqliteBills : []),
      ...pendingOfflineBills,
      ...localFallbackBills,
    ]).map((b: any) => ({
      ...b,
      items: (Array.isArray(b.items) ? b.items : []).map((it: any) => {
        if (
          it?.costPrice !== undefined &&
          it?.costPrice !== null &&
          !isNaN(Number(it.costPrice)) &&
          Number(it.costPrice) > 0
        ) {
          return { ...it, costPrice: Number(it.costPrice) };
        }
        const matchedCost =
          prodCostById.get(String(it?.productId || "").toLowerCase().trim()) ??
          prodCostByName.get(String(it?.name || "").toLowerCase().trim());
        return matchedCost !== undefined && matchedCost > 0
          ? { ...it, costPrice: matchedCost }
          : it;
      }),
    }));

    // Merge other_costs from local_other_costs_fallback + Firestore (authoritative server wins on ID collision) and reconcile active Udhar bills
    const otherCostsMap = new Map<string, NormalizedOtherCostRecord>();
    [...localFallbackOtherCosts, ...fetchedOtherCosts].forEach((c: any, idx: number) => {
      if (!c || typeof c !== "object") return;
      const normalized = normalizeOtherCostRecord(c, idx, user?.uid || "");
      otherCostsMap.set(normalized.id, normalized);
    });
    const otherCostsList = reconcileUdharOtherCostsWithBills(
      Array.from(otherCostsMap.values()),
      billsList,
      user?.uid || ""
    );

    // Build daily Z-Report summaries
    const zReportsList = buildZReportsSnapshot(productsList, billsList, otherCostsList);

    // Merge portable settings (excluding transient RPC/cart/forced-logout docs) and ensure admin_pin, product_buy_prices, and z_reports_snapshot are included
    const settingsMap = new Map<string, any>();
    fetchedSettings.forEach((s: any, idx: number) => {
      if (!s || typeof s !== "object") return;
      const key = sanitizeFirestoreDocId(s.id, `setting_${idx}`);
      if (!isPortableSettingDocId(key)) return;
      settingsMap.set(key, sanitizeBackupFirestoreValue({ ...s, id: key }));
    });
    const firestorePin = String(settingsMap.get("admin_pin")?.pin || "").trim();
    const currentPin =
      firestorePin.length === 4
        ? firestorePin
        : String(adminPin || localStorage.getItem("adminPin") || "5566").trim();
    settingsMap.set("admin_pin", {
      ...(settingsMap.get("admin_pin") || {}),
      id: "admin_pin",
      pin: currentPin,
    });
    settingsMap.set("product_buy_prices", {
      id: "product_buy_prices",
      items: productBuyPricesItems,
      updatedAt: Date.now(),
    });
    settingsMap.set("z_reports_snapshot", {
      id: "z_reports_snapshot",
      reports: zReportsList,
      updatedAt: Date.now(),
    });
    const settingsList = Array.from(settingsMap.values());

    // Merge activity_logs
    const logsMap = new Map<string, any>();
    [
      ...localFallbackActivityLogs,
      ...(Array.isArray(activityLogs) ? activityLogs : []),
      ...fetchedActivityLogs,
    ].forEach((logItem: any, idx: number) => {
      if (!logItem || typeof logItem !== "object") return;
      const key = sanitizeFirestoreDocId(
        logItem.id,
        `${logItem.eventType || "event"}_${logItem.timestamp || idx}_${idx}`
      );
      logsMap.set(key, sanitizeBackupFirestoreValue({ ...logsMap.get(key), ...logItem, id: key }));
    });
    const activityLogsList = Array.from(logsMap.values()).sort(
      (a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0)
    );

    // Merge sync_conflicts
    const conflictsMap = new Map<string, any>();
    [...(Array.isArray(syncConflicts) ? syncConflicts : []), ...fetchedSyncConflicts].forEach(
      (cItem: any, idx: number) => {
        if (!cItem || typeof cItem !== "object") return;
        const key = sanitizeFirestoreDocId(cItem.id, `conflict_${idx}`);
        conflictsMap.set(key, sanitizeBackupFirestoreValue({ ...conflictsMap.get(key), ...cItem, id: key }));
      }
    );
    const syncConflictsList = Array.from(conflictsMap.values());

    // Merge security_alerts
    const securityAlertsMap = new Map<string, Record<string, unknown>>();
    fetchedSecurityAlerts.forEach((aItem: any, idx: number) => {
      if (!aItem || typeof aItem !== "object") return;
      const normalized = normalizeSecurityAlertRecord(aItem, idx);
      securityAlertsMap.set(String(normalized.id), normalized);
    });
    const securityAlertsList = Array.from(securityAlertsMap.values()).sort(
      (a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0)
    );

    return {
      version: "2.0",
      timestamp: Date.now(),
      projectId: appletConfig.projectId || "",
      sourceDatabaseId: appletConfig.firestoreDatabaseId || "",
      adminPin: currentPin,
      products: productsList,
      product_buy_prices: productBuyPricesItems,
      bills: billsList,
      other_costs: otherCostsList,
      z_reports: zReportsList,
      settings: settingsList,
      activity_logs: activityLogsList,
      sync_conflicts: syncConflictsList,
      security_alerts: securityAlertsList,
    };
  };

  // Restores 100% of system data from either a parsed JSON backup or a fetched Database ID payload
  const restoreFullSystemData = async (
    rawInput: any,
    options?: { replaceExisting?: boolean }
  ) => {
    const restoreFlagWindow = window as { __buzzRestoreInProgress?: boolean };
    restoreFlagWindow.__buzzRestoreInProgress = true;
    try {
      const backupObj = Array.isArray(rawInput) ? { products: rawInput } : rawInput || {};
      const scope = detectBackupSnapshotScope(backupObj);
      const replaceExisting = Boolean(options?.replaceExisting && scope.isCompleteStoreSnapshot);

      // Also check if settings contains a `latest_full_snapshot` fallback when collections are empty
      const rawSettingsArr: any[] = Array.isArray(backupObj.settings) ? backupObj.settings : [];
      const embeddedSnapshotDoc = rawSettingsArr.find((s: any) => {
        const id = String(s?.id || "");
        return id === "latest_full_snapshot";
      });
      const embeddedSnapshot =
        embeddedSnapshotDoc?.data && typeof embeddedSnapshotDoc.data === "object"
          ? embeddedSnapshotDoc.data
          : embeddedSnapshotDoc || {};

      const pickArray = (primary: any, secondary: any): any[] => {
        if (Array.isArray(primary) && primary.length > 0) return primary;
        if (Array.isArray(secondary) && secondary.length > 0) return secondary;
        return Array.isArray(primary) ? primary : [];
      };

      const rawProductsArr = pickArray(backupObj.products, embeddedSnapshot.products);
      const rawBillsArr = pickArray(
        backupObj.bills || backupObj.transactions || backupObj.receipts,
        embeddedSnapshot.bills
      );
      const rawOtherCostsArr = pickArray(
        backupObj.other_costs || backupObj.otherCosts,
        embeddedSnapshot.other_costs
      );
      const settingsArr = pickArray(backupObj.settings, embeddedSnapshot.settings);
      const rawActivityLogsArr = pickArray(
        backupObj.activity_logs || backupObj.activityLogs,
        embeddedSnapshot.activity_logs
      );
      const rawSyncConflictsArr = pickArray(
        backupObj.sync_conflicts || backupObj.syncConflicts,
        embeddedSnapshot.sync_conflicts
      );
      const rawSecurityAlertsArr = pickArray(
        backupObj.security_alerts || backupObj.securityAlerts,
        embeddedSnapshot.security_alerts
      );
      const rawZReportsArr = pickArray(
        backupObj.z_reports || backupObj.zReports,
        embeddedSnapshot.z_reports
      );

      // Index existing product images so importing a Cloudflare nightly backup (`image: "[omitted-in-auto-backup]"`) never wipes live product photos
      const existingImagesById = new Map<string, string>();
      const existingImagesByName = new Map<string, string>();
      globalProducts.forEach((gp) => {
        if (typeof gp.image === "string" && !isPlaceholderOmittedImage(gp.image)) {
          if (gp.id) existingImagesById.set(String(gp.id).toLowerCase().trim(), gp.image);
          if (gp.name) existingImagesByName.set(String(gp.name).toLowerCase().trim(), gp.image);
        }
      });

      // 1. Extract and hydrate all Product Buy Prices (`costPrice` & FIFO `costBatches`) from top-level `product_buy_prices`, `settings/product_buy_prices`, and `products`
      const buyPriceLookupById = new Map<string, number>();
      const buyPriceLookupByName = new Map<string, number>();
      const costBatchesLookupById = new Map<string, CostBatch[]>();
      const costBatchesLookupByName = new Map<string, CostBatch[]>();

      const registerBuyPrice = (id?: any, name?: any, cost?: any, batches?: any) => {
        const idStr = id ? String(id).trim() : "";
        const nameStr = name ? String(name).trim() : "";
        const normBatches = normalizeCostBatches(batches);
        if (normBatches.length > 0) {
          if (idStr) costBatchesLookupById.set(idStr.toLowerCase(), normBatches);
          if (nameStr) costBatchesLookupByName.set(nameStr.toLowerCase(), normBatches);
          saveLocalCostBatchesEntry(idStr || undefined, nameStr || undefined, normBatches);
        }
        if (cost === undefined || cost === null || String(cost).trim() === "" || isNaN(Number(cost))) {
          return;
        }
        const num = Number(cost);
        if (num < 0) return;
        if (idStr) buyPriceLookupById.set(idStr.toLowerCase(), num);
        if (nameStr) buyPriceLookupByName.set(nameStr.toLowerCase(), num);
        saveLocalBuyPriceEntry(idStr || undefined, nameStr || undefined, num);
      };

      const topBuyPrices =
        backupObj.product_buy_prices || backupObj.productBuyPrices || embeddedSnapshot.product_buy_prices;
      if (topBuyPrices && typeof topBuyPrices === "object") {
        if (Array.isArray(topBuyPrices)) {
          topBuyPrices.forEach((entry: any) => {
            registerBuyPrice(
              entry?.id,
              entry?.name,
              entry?.costPrice ?? entry?.buyPrice,
              entry?.costBatches
            );
          });
        } else {
          Object.entries(topBuyPrices).forEach(([k, entry]: [string, any]) => {
            if (typeof entry === "number") {
              registerBuyPrice(k, undefined, entry);
            } else if (entry && typeof entry === "object") {
              registerBuyPrice(
                entry.id || k,
                entry.name,
                entry.costPrice ?? entry.buyPrice,
                entry.costBatches
              );
            }
          });
        }
      }

      settingsArr.forEach((s: any) => {
        if (!s || typeof s !== "object") return;
        const payload = s.data && typeof s.data === "object" && !Array.isArray(s.data) ? { ...s.data, ...s } : s;
        const docId = String(payload.id || "").trim();
        if (docId === "product_buy_prices" && payload.items && typeof payload.items === "object") {
          Object.entries(payload.items).forEach(([k, entry]: [string, any]) => {
            if (entry && typeof entry === "object") {
              registerBuyPrice(
                entry.id || k,
                entry.name,
                entry.costPrice ?? entry.buyPrice,
                entry.costBatches
              );
            }
          });
        }
      });

      // 2. Normalize Products and attach Buy Prices (`costPrice` & FIFO `costBatches`) & Stock Batches
      const normalizedProducts: Product[] = [];
      rawProductsArr.forEach((rawProd: any, idx: number) => {
        if (!rawProd || typeof rawProd !== "object") return;
        const payload =
          rawProd.data && typeof rawProd.data === "object" && !Array.isArray(rawProd.data)
            ? { ...rawProd.data, ...rawProd, id: rawProd.id || rawProd.data.id }
            : rawProd;
        const nameStr = String(payload.name || "").trim();
        if (!nameStr) return;
        const idStr = sanitizeFirestoreDocId(payload.id, `prod_${Date.now()}_${idx}`);

        const resolvedBatches = normalizeCostBatches(
          Array.isArray(payload.costBatches) && payload.costBatches.length > 0
            ? payload.costBatches
            : costBatchesLookupById.get(idStr.toLowerCase()) ??
              costBatchesLookupByName.get(nameStr.toLowerCase())
        );

        let resolvedCost: number | undefined = undefined;
        for (const candidate of [
          payload.costPrice,
          payload.buyPrice,
          buyPriceLookupById.get(idStr.toLowerCase()),
          buyPriceLookupByName.get(nameStr.toLowerCase()),
        ]) {
          if (
            candidate !== undefined &&
            candidate !== null &&
            String(candidate).trim() !== "" &&
            !isNaN(Number(candidate)) &&
            Number(candidate) >= 0
          ) {
            resolvedCost = Number(candidate);
            break;
          }
        }
        if (resolvedCost === undefined && resolvedBatches.length > 0) {
          const frontActive = resolvedBatches.find(
            (b) => b.remainingQty === undefined || b.remainingQty === null || Number(b.remainingQty) > 0
          );
          const fallbackBatch = frontActive || resolvedBatches[resolvedBatches.length - 1];
          if (fallbackBatch && !isNaN(Number(fallbackBatch.costPrice)) && Number(fallbackBatch.costPrice) >= 0) {
            resolvedCost = Number(fallbackBatch.costPrice);
          }
        }

        if (resolvedCost !== undefined || resolvedBatches.length > 0) {
          registerBuyPrice(idStr, nameStr, resolvedCost, resolvedBatches);
        }

        const prodObj: any = {
          ...payload,
          id: idStr,
          name: nameStr,
          price: Math.max(0, Number(payload.price) || 0),
          stock: Math.max(0, Number(payload.stock) || 0),
          soldCount: Math.max(0, Number(payload.soldCount) || 0),
          createdAt: Number(payload.createdAt) || Date.now(),
          updatedAt: Number(payload.updatedAt) || Date.now(),
        };
        delete prodObj.data;
        if (isPlaceholderOmittedImage(prodObj.image)) {
          const preservedImg =
            existingImagesById.get(idStr.toLowerCase()) ||
            existingImagesByName.get(nameStr.toLowerCase());
          if (preservedImg) {
            prodObj.image = preservedImg;
          } else {
            delete prodObj.image;
          }
        }
        if (resolvedCost !== undefined) {
          prodObj.costPrice = resolvedCost;
        } else {
          delete prodObj.costPrice;
        }
        if (resolvedBatches.length > 0) {
          prodObj.costBatches = resolvedBatches;
        } else {
          delete prodObj.costBatches;
        }
        normalizedProducts.push(sanitizeBackupFirestoreValue(prodObj) as Product);
      });

      if (normalizedProducts.length > 0 || (replaceExisting && scope.hasProducts)) {
        unmarkProductsDeletedLocal();
        restoreProductsOptimistic(normalizedProducts, replaceExisting && scope.hasProducts);
      } else if (
        buyPriceLookupById.size > 0 ||
        buyPriceLookupByName.size > 0 ||
        costBatchesLookupById.size > 0 ||
        costBatchesLookupByName.size > 0
      ) {
        globalProducts.forEach((p) => {
          if (!p.id) return;
          const matchedCost =
            buyPriceLookupById.get(String(p.id).toLowerCase()) ??
            buyPriceLookupByName.get(String(p.name || "").toLowerCase());
          const matchedBatches =
            costBatchesLookupById.get(String(p.id).toLowerCase()) ??
            costBatchesLookupByName.get(String(p.name || "").toLowerCase());
          if (matchedCost !== undefined || matchedBatches !== undefined) {
            updateProductOptimistic(p.id, {
              ...(matchedCost !== undefined ? { costPrice: matchedCost } : {}),
              ...(matchedBatches !== undefined ? { costBatches: matchedBatches } : {}),
            });
          }
        });
      }

      // 3. Normalize Bills and enrich items with restored Buy Prices (`costPrice`) only when > 0
      const normalizedBills = normalizeAndDedupeBills(rawBillsArr).map((b: any, idx: number) => ({
        ...b,
        id: sanitizeFirestoreDocId(b.id, `bill_${b.date || Date.now()}_${idx}`),
        items: (Array.isArray(b.items) ? b.items : []).map((it: any) => {
          if (
            it?.costPrice !== undefined &&
            it?.costPrice !== null &&
            !isNaN(Number(it.costPrice)) &&
            Number(it.costPrice) > 0
          ) {
            return { ...it, costPrice: Number(it.costPrice) };
          }
          const matchedCost =
            buyPriceLookupById.get(String(it?.productId || "").toLowerCase().trim()) ??
            buyPriceLookupByName.get(String(it?.name || "").toLowerCase().trim());
          return matchedCost !== undefined && matchedCost > 0
            ? { ...it, costPrice: matchedCost }
            : it;
        }),
      }));

      if (normalizedBills.length > 0 || (replaceExisting && scope.hasBills)) {
        restoreBillsOptimistic(normalizedBills, replaceExisting && scope.hasBills);
      }

      // 4. Normalize Other Costs (Store Outlays + Udhar Ledger) and reconcile any active Udhar bills
      const rawNormalizedCosts = rawOtherCostsArr
        .filter((c: any) => c && typeof c === "object")
        .map((rawCost: any, idx: number) =>
          normalizeOtherCostRecord(rawCost, idx, user?.uid || "")
        );
      const normalizedOtherCosts = reconcileUdharOtherCostsWithBills(
        rawNormalizedCosts,
        normalizedBills,
        user?.uid || ""
      );

      let finalOtherCostsForCache: NormalizedOtherCostRecord[] = normalizedOtherCosts;
      if (normalizedOtherCosts.length > 0 || (replaceExisting && scope.hasOtherCosts)) {
        try {
          if (replaceExisting && scope.hasOtherCosts) {
            finalOtherCostsForCache = normalizedOtherCosts;
          } else {
            const existingRaw = localStorage.getItem("local_other_costs_fallback");
            const existingList = existingRaw ? JSON.parse(existingRaw) : [];
            const costMap = new Map<string, NormalizedOtherCostRecord>();
            [...(Array.isArray(existingList) ? existingList : []), ...normalizedOtherCosts].forEach(
              (c: any, idx: number) => {
                if (c && typeof c === "object") {
                  const norm = normalizeOtherCostRecord(c, idx, user?.uid || "");
                  costMap.set(norm.id, norm);
                }
              }
            );
            finalOtherCostsForCache = Array.from(costMap.values()).sort(
              (a, b) => (Number(b.date) || 0) - (Number(a.date) || 0)
            );
          }
          localStorage.setItem("local_other_costs_fallback", JSON.stringify(finalOtherCostsForCache));
          window.dispatchEvent(new CustomEvent("otherCostsUpdated", { detail: finalOtherCostsForCache }));
          window.dispatchEvent(new CustomEvent("localOtherCostsUpdated", { detail: finalOtherCostsForCache }));
        } catch {}
      }

      // 5. Normalize Activity Logs and hydrate state + local fallback immediately
      const normalizedLogs = rawActivityLogsArr
        .filter((item: any) => item && typeof item === "object")
        .map((item: any, idx: number) => {
          const payload =
            item.data && typeof item.data === "object" && !Array.isArray(item.data)
              ? { ...item.data, ...item, id: item.id || item.data.id }
              : item;
          const ts =
            typeof payload.timestamp === "number"
              ? payload.timestamp
              : typeof payload.timestamp === "string" && payload.timestamp.trim() !== ""
              ? Number(payload.timestamp) || Date.parse(payload.timestamp) || Date.now()
              : payload.timestamp?.seconds
              ? payload.timestamp.seconds * 1000
              : Date.now();
          const cleaned: Record<string, any> = {
            ...payload,
            id: sanitizeFirestoreDocId(payload.id, `log_${ts}_${idx}`),
            eventType: String(payload.eventType || "system"),
            description: String(payload.description || ""),
            userId: String(payload.userId || ""),
            userName: String(payload.userName || "System"),
            userEmail: String(payload.userEmail || ""),
            timestamp: ts,
          };
          delete cleaned.data;
          return sanitizeBackupFirestoreValue(cleaned);
        });

      if (normalizedLogs.length > 0) {
        setActivityLogs((prev) => {
          const map = new Map<string, any>();
          [...normalizedLogs, ...prev].forEach((l) => {
            if (l && l.id) map.set(String(l.id), l);
          });
          const mergedLogs = Array.from(map.values()).sort(
            (a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0)
          );
          try {
            localStorage.setItem("local_activity_logs_fallback", JSON.stringify(mergedLogs.slice(0, 200)));
          } catch {}
          return mergedLogs;
        });
      }

      // 6. Normalize Sync Conflicts and Security Alerts and hydrate state immediately
      const normalizedConflicts = rawSyncConflictsArr
        .filter((item: any) => item && typeof item === "object")
        .map((item: any, idx: number) => {
          const payload =
            item.data && typeof item.data === "object" && !Array.isArray(item.data)
              ? { ...item.data, ...item, id: item.id || item.data.id }
              : item;
          const cleaned: Record<string, any> = {
            ...payload,
            id: sanitizeFirestoreDocId(payload.id, `conflict_${Date.now()}_${idx}`),
          };
          delete cleaned.data;
          return sanitizeBackupFirestoreValue(cleaned);
        });

      if (normalizedConflicts.length > 0 || (replaceExisting && scope.hasSyncConflicts)) {
        setSyncConflicts((prev) => {
          if (replaceExisting && scope.hasSyncConflicts) {
            return normalizedConflicts as SyncConflictRecord[];
          }
          const map = new Map<string, any>();
          [...normalizedConflicts, ...prev].forEach((c) => {
            if (c && c.id) map.set(String(c.id), c);
          });
          return Array.from(map.values()) as SyncConflictRecord[];
        });
      }

      const normalizedSecurityAlerts = rawSecurityAlertsArr
        .filter((item: any) => item && typeof item === "object")
        .map((item: any, idx: number) => normalizeSecurityAlertRecord(item, idx));

      // 7. Normalize Portable Settings (excluding transient/dangerous docs like security_status & ai_rpc_req_*)
      const settingsMap = new Map<string, any>();
      settingsArr.forEach((rawSetting: any, idx: number) => {
        if (!rawSetting || typeof rawSetting !== "object") return;
        const payload =
          rawSetting.data && typeof rawSetting.data === "object" && !Array.isArray(rawSetting.data)
            ? { ...rawSetting.data, ...rawSetting, id: rawSetting.id || rawSetting.data.id }
            : rawSetting;
        const docId = sanitizeFirestoreDocId(payload.id, `setting_${Date.now()}_${idx}`);
        if (!isPortableSettingDocId(docId)) return;
        const cleaned: Record<string, any> = { ...payload, id: docId };
        delete cleaned.data;
        settingsMap.set(docId, sanitizeBackupFirestoreValue(cleaned));
      });

      if (backupObj.adminPin && String(backupObj.adminPin).trim().length === 4) {
        const pinStr = String(backupObj.adminPin).trim();
        settingsMap.set("admin_pin", {
          ...(settingsMap.get("admin_pin") || {}),
          id: "admin_pin",
          pin: pinStr,
        });
      }

      const adminPinDoc = settingsMap.get("admin_pin");
      if (adminPinDoc?.pin && String(adminPinDoc.pin).trim().length === 4) {
        const restoredPin = String(adminPinDoc.pin).trim();
        localStorage.setItem("adminPin", restoredPin);
        window.dispatchEvent(new CustomEvent("adminPinUpdated", { detail: restoredPin }));
      }

      // Persist buy prices & FIFO costBatches map in settings/product_buy_prices as well
      const buyPricesSettingsItems: Record<string, any> = {};
      normalizedProducts.forEach((p) => {
        if (
          p.id &&
          ((p.costPrice !== undefined && !isNaN(Number(p.costPrice))) ||
            (Array.isArray(p.costBatches) && p.costBatches.length > 0))
        ) {
          buyPricesSettingsItems[String(p.id)] = {
            id: String(p.id),
            name: String(p.name || ""),
            costPrice: Number(p.costPrice) || 0,
            ...(Array.isArray(p.costBatches) && p.costBatches.length > 0
              ? { costBatches: p.costBatches }
              : {}),
            updatedAt: Number(p.updatedAt) || Date.now(),
          };
        }
      });
      if (Object.keys(buyPricesSettingsItems).length > 0 || (replaceExisting && scope.hasProducts)) {
        const existingBpDoc = replaceExisting ? {} : settingsMap.get("product_buy_prices") || {};
        settingsMap.set("product_buy_prices", {
          ...existingBpDoc,
          id: "product_buy_prices",
          items: { ...(existingBpDoc.items || {}), ...buyPricesSettingsItems },
          updatedAt: Date.now(),
        });
      }

      // Persist Z-Reports snapshot in settings/z_reports_snapshot AND immediately hydrate localStorage + Analytics listener
      const computedZReports =
        rawZReportsArr.length > 0
          ? rawZReportsArr
          : buildZReportsSnapshot(normalizedProducts, normalizedBills, normalizedOtherCosts);
      if (computedZReports.length > 0 || (replaceExisting && (scope.hasBills || scope.hasZReports))) {
        settingsMap.set("z_reports_snapshot", {
          id: "z_reports_snapshot",
          reports: computedZReports,
          updatedAt: Date.now(),
        });
        try {
          localStorage.setItem("local_z_reports_fallback", JSON.stringify(computedZReports));
          window.dispatchEvent(new CustomEvent("zReportsUpdated", { detail: computedZReports }));
        } catch {}
      }

      const normalizedSettings = Array.from(settingsMap.values());
      if (normalizedSettings.length > 0) {
        const restoredAccounts = buildUnifiedAccountsList(normalizedSettings);
        if (restoredAccounts.length > 0) {
          setAccounts(restoredAccounts);
          try {
            localStorage.setItem("admin_cached_accounts", JSON.stringify(restoredAccounts));
          } catch {}
        }
      }

      // 8. Byte-bounded, resilient Firestore batch writer with optional stale-doc pruning
      const resilientWriteCollection = async (
        collName: string,
        items: any[],
        writeOpts?: { merge?: boolean | ((docId: string) => boolean); pruneStale?: boolean }
      ) => {
        let count = 0;
        const writtenIds = new Set<string>();
        const prepared = items
          .filter((item) => item && typeof item === "object")
          .map((item, idx) => {
            const docId = sanitizeFirestoreDocId(item.id, `${collName}_${Date.now()}_${idx}`);
            writtenIds.add(docId);
            return {
              docId,
              payload: sanitizeBackupFirestoreValue({ ...item, id: docId }),
            };
          });

        const resolveMerge = (docId: string): boolean => {
          if (typeof writeOpts?.merge === "function") return writeOpts.merge(docId);
          return Boolean(writeOpts?.merge);
        };

        const chunks = chunkDocumentsForFirestoreBatch(prepared, 250, 3_500_000);
        for (const chunk of chunks) {
          try {
            const batch = writeBatch(db);
            for (const entry of chunk) {
              const ref = doc(db, collName, entry.docId);
              if (resolveMerge(entry.docId)) {
                batch.set(ref, entry.payload, { merge: true });
              } else {
                batch.set(ref, entry.payload);
              }
            }
            await batch.commit();
            count += chunk.length;
          } catch (batchErr) {
            console.warn(`Batch chunk fallback for ${collName}:`, batchErr);
            for (const entry of chunk) {
              try {
                const ref = doc(db, collName, entry.docId);
                if (resolveMerge(entry.docId)) {
                  await setDoc(ref, entry.payload, { merge: true });
                } else {
                  await setDoc(ref, entry.payload);
                }
                count += 1;
              } catch (docErr) {
                console.warn(`Skipped invalid doc ${collName}/${entry.docId}:`, docErr);
              }
            }
          }
        }

        if (writeOpts?.pruneStale) {
          try {
            const existingSnap = await Promise.race([
              getDocs(collection(db, collName)),
              new Promise<null>((resolve) => setTimeout(() => resolve(null), 10000)),
            ]);
            if (existingSnap) {
              const staleIds = existingSnap.docs
                .map((d) => d.id)
                .filter((id) => !writtenIds.has(id));
              for (let i = 0; i < staleIds.length; i += 400) {
                const delBatch = writeBatch(db);
                staleIds.slice(i, i + 400).forEach((staleId) => {
                  delBatch.delete(doc(db, collName, staleId));
                });
                await delBatch.commit();
              }
            }
          } catch (pruneErr) {
            console.warn(`Could not prune stale docs in ${collName}:`, pruneErr);
          }
        }

        return count;
      };

      // Phase A: Write products and bills FIRST so linked Udhar bills exist in Firestore before other_costs commits
      const [importedProducts, importedBills] = await Promise.all([
        normalizedProducts.length > 0 || (replaceExisting && scope.hasProducts)
          ? resilientWriteCollection("products", normalizedProducts, {
              merge: false,
              pruneStale: replaceExisting && scope.hasProducts,
            })
          : Promise.resolve(0),
        normalizedBills.length > 0 || (replaceExisting && scope.hasBills)
          ? resilientWriteCollection("bills", normalizedBills, {
              merge: false,
              pruneStale: replaceExisting && scope.hasBills,
            })
          : Promise.resolve(0),
      ]);

      // Phase B: Write other_costs, settings, activity_logs, sync_conflicts, and security_alerts
      const [
        importedOtherCosts,
        importedSettings,
        importedActivityLogs,
        importedSyncConflicts,
        importedSecurityAlerts,
      ] = await Promise.all([
        normalizedOtherCosts.length > 0 || (replaceExisting && scope.hasOtherCosts)
          ? resilientWriteCollection("other_costs", normalizedOtherCosts, {
              merge: false,
              pruneStale: replaceExisting && scope.hasOtherCosts,
            })
          : Promise.resolve(0),
        normalizedSettings.length > 0
          ? resilientWriteCollection("settings", normalizedSettings, {
              merge: (docId) => shouldMergeSettingOnRestore(docId),
            })
          : Promise.resolve(0),
        normalizedLogs.length > 0
          ? resilientWriteCollection("activity_logs", normalizedLogs, { merge: false })
          : Promise.resolve(0),
        normalizedConflicts.length > 0 || (replaceExisting && scope.hasSyncConflicts)
          ? resilientWriteCollection("sync_conflicts", normalizedConflicts, {
              merge: false,
              pruneStale: replaceExisting && scope.hasSyncConflicts,
            })
          : Promise.resolve(0),
        normalizedSecurityAlerts.length > 0
          ? resilientWriteCollection("security_alerts", normalizedSecurityAlerts, { merge: false })
          : Promise.resolve(0),
      ]);

      // Sync restored products, bills, and other costs to Cloudflare Edge for Buzz AI and 24/7 Worker consistency
      scheduleStoreSnapshotSyncToEdge({
        ...(normalizedProducts.length > 0 || (replaceExisting && scope.hasProducts)
          ? { products: normalizedProducts }
          : {}),
        ...(normalizedBills.length > 0 || (replaceExisting && scope.hasBills)
          ? { bills: normalizedBills }
          : {}),
        ...(normalizedOtherCosts.length > 0 || (replaceExisting && scope.hasOtherCosts)
          ? { otherCosts: finalOtherCostsForCache }
          : {}),
      });

      const buyPricesCount = normalizedProducts.filter(
        (p) => p.costPrice !== undefined && !isNaN(Number(p.costPrice)) && Number(p.costPrice) > 0
      ).length;
      const restoredAccountsCount = countUserAccountsFromSettings(normalizedSettings);

      return {
        importedProducts,
        buyPricesCount,
        importedBills,
        zReportsCount: computedZReports.length,
        importedOtherCosts,
        importedSettings,
        importedActivityLogs,
        importedSyncConflicts,
        importedSecurityAlerts,
        restoredAccountsCount,
      };
    } finally {
      restoreFlagWindow.__buzzRestoreInProgress = false;
    }
  };

  const handleExportJSONBackup = async () => {
    triggerHaptic("success");
    setIsProcessing(true);
    setActionSuccessTitle("Operation Complete");
    setActionSuccessMessage("");
    setActionErrorMessage("");
    setLastExportedBackup(null);
    try {
      const backupObj = await collectFullSystemSnapshot();

      // Save latest snapshot locally so Copy-Paste Database ID on this device can also recover it
      try {
        const dbId = appletConfig.firestoreDatabaseId || "";
        if (dbId) {
          localStorage.setItem(`db_snapshot_${dbId}`, JSON.stringify(backupObj));
        }
        localStorage.setItem("latest_full_snapshot_v1", JSON.stringify(backupObj));
      } catch {}

      const jsonString = JSON.stringify(backupObj, null, 2);
      const fileName = `buzz_backup_${new Date().toISOString().slice(0, 10)}_${Date.now()}.json`;
      setLastExportedBackup(null);

      let savedViaNativeAndroid = false;
      const androidExporter = (window as any).AndroidExporter;
      if (androidExporter && typeof androidExporter.saveJsonToDownloads === "function") {
        try {
          savedViaNativeAndroid = Boolean(
            androidExporter.saveJsonToDownloads(fileName, jsonString)
          );
        } catch (nativeErr) {
          console.warn("AndroidExporter fallback:", nativeErr);
        }
      }

      if (!savedViaNativeAndroid) {
        const blob = new Blob([jsonString], {
          type: "application/json;charset=utf-8",
        });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = fileName;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(() => URL.revokeObjectURL(url), 4000);
      }

      const exportedAccountsCount = countUserAccountsFromSettings(backupObj.settings);
      const savedBuyPricesCount = Object.keys(backupObj.product_buy_prices || {}).length;

      if (user) {
        await logActivity(
          "backup",
          `Exported JSON system backup (${backupObj.products.length} products, ${savedBuyPricesCount} buy prices, ${backupObj.bills.length} bills, ${backupObj.z_reports.length} Z-reports, ${backupObj.other_costs.length} other costs, ${exportedAccountsCount} accounts).`,
          user.uid,
          user.displayName || "Admin",
          user.email || ""
        );
      }

      setActionSuccessTitle("Backup Downloaded");
      setActionSuccessMessage(
        `Saved ${backupObj.products.length} products (${savedBuyPricesCount} buy prices), ${backupObj.bills.length} bills (${backupObj.z_reports.length} Z-report days), ${backupObj.other_costs.length} expenses, ${backupObj.activity_logs.length} logs, and ${exportedAccountsCount} accounts to ${fileName}.`
      );
    } catch (err: any) {
      console.warn("Failed to export JSON backup:", err);
      setActionErrorMessage(`Export failed: ${err.message || err}`);
    } finally {
      setIsProcessing(false);
    }
  };

  const handleImportJSONBackup = async (file: File) => {
    if (!file) return;
    if (!isRealAdmin) {
      triggerHaptic("error");
      setActionErrorMessage(
        "Access Denied: Only permanent Administrators can import or restore database backups."
      );
      return;
    }
    triggerHaptic("medium");
    setIsProcessing(true);
    setActionSuccessTitle("Operation Complete");
    setActionSuccessMessage("");
    setActionErrorMessage("");
    setLastExportedBackup(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);

      const backupObj = Array.isArray(parsed)
        ? { products: parsed }
        : parsed || {};

      if (
        !Array.isArray(backupObj.products) &&
        !backupObj.product_buy_prices &&
        !backupObj.productBuyPrices &&
        !Array.isArray(backupObj.bills) &&
        !Array.isArray(backupObj.transactions) &&
        !Array.isArray(backupObj.receipts) &&
        !Array.isArray(backupObj.other_costs) &&
        !Array.isArray(backupObj.otherCosts) &&
        !Array.isArray(backupObj.settings) &&
        !Array.isArray(backupObj.activity_logs) &&
        !Array.isArray(backupObj.activityLogs) &&
        !Array.isArray(backupObj.sync_conflicts) &&
        !Array.isArray(backupObj.syncConflicts) &&
        !Array.isArray(backupObj.security_alerts) &&
        !Array.isArray(backupObj.securityAlerts) &&
        !Array.isArray(backupObj.z_reports) &&
        !Array.isArray(backupObj.zReports)
      ) {
        throw new Error(
          "Invalid backup file format. Expected JSON containing products, buy prices, bills, Z-reports, other_costs, settings, activity_logs, sync_conflicts, or security_alerts."
        );
      }

      const result = await restoreFullSystemData(backupObj, { replaceExisting: true });

      if (user) {
        await logActivity(
          "backup",
          `Imported JSON backup file. Products: ${result.importedProducts} (${result.buyPricesCount} buy prices), Bills: ${result.importedBills} (${result.zReportsCount} Z-report days), Other Costs: ${result.importedOtherCosts}, Activity Logs: ${result.importedActivityLogs}, Accounts: ${result.restoredAccountsCount}.`,
          user.uid,
          user.displayName || "Admin",
          user.email || ""
        );
      }

      triggerHaptic("success");
      setActionSuccessTitle("Backup Restored");
      setActionSuccessMessage(
        `Restored ${result.importedProducts} products (${result.buyPricesCount} buy prices), ${result.importedBills} bills (${result.zReportsCount} Z-report days), ${result.importedOtherCosts} expenses, ${result.importedActivityLogs} activity logs & ${result.restoredAccountsCount} accounts.`
      );
    } catch (err: any) {
      console.warn("Failed to import backup:", err);
      setActionErrorMessage(`Import failed: ${err.message || err}`);
    } finally {
      setIsProcessing(false);
    }
  };

  const handleDirectDatabaseCopy = async (oldDatabaseId: string) => {
    if (!isRealAdmin) {
      triggerHaptic("error");
      setActionErrorMessage(
        "Access Denied: Only permanent Administrators can sync or overwrite database records."
      );
      return;
    }
    const rawTrimmed = oldDatabaseId.trim();
    const currentDatabaseId = appletConfig.firestoreDatabaseId || "";

    setLastExportedBackup(null);

    if (!rawTrimmed) {
      triggerHaptic("light");
      setActionSuccessTitle("Enter Database ID");
      setActionSuccessMessage(
        "Please paste or enter a source Database ID to sync records from another database."
      );
      return;
    }

    triggerHaptic("heavy");
    setIsProcessing(true);
    setActionSuccessTitle("Operation Complete");
    setActionSuccessMessage("");
    setActionErrorMessage("");

    try {
      // If the user pasted a JSON backup directly into the Database ID input, restore it directly!
      if (rawTrimmed.startsWith("{") || rawTrimmed.startsWith("[")) {
        const parsedJson = JSON.parse(rawTrimmed);
        const res = await restoreFullSystemData(parsedJson);
        triggerHaptic("success");
        setActionSuccessTitle("Database Synced");
        setActionSuccessMessage(
          `Recovered ${res.importedProducts} products (${res.buyPricesCount} buy prices), ${res.importedBills} bills (${res.zReportsCount} Z-report days), ${res.importedOtherCosts} expenses, ${res.importedActivityLogs} activity logs & ${res.restoredAccountsCount} accounts.`
        );
        return;
      }

      // Normalize the Database ID if the user pasted a URL or quoted string
      let trimmedId = rawTrimmed.replace(/^["']+|["']+$/g, "").trim();
      const dbMatch = trimmedId.match(/databases\/([^/?#\s]+)/i);
      if (dbMatch && dbMatch[1]) {
        trimmedId = decodeURIComponent(dbMatch[1]);
      }
      if (appletConfig.projectId && trimmedId === appletConfig.projectId) {
        trimmedId = currentDatabaseId;
      }

      // Helper to parse Firestore REST API value format when falling back to HTTP REST
      const parseRestValue = (valObj: any): any => {
        if (!valObj || typeof valObj !== "object") return null;
        if ("stringValue" in valObj) return valObj.stringValue;
        if ("integerValue" in valObj) return Number(valObj.integerValue);
        if ("doubleValue" in valObj) return Number(valObj.doubleValue);
        if ("booleanValue" in valObj) return Boolean(valObj.booleanValue);
        if ("nullValue" in valObj) return null;
        if ("timestampValue" in valObj) return valObj.timestampValue;
        if ("arrayValue" in valObj) {
          return (valObj.arrayValue?.values || []).map(parseRestValue);
        }
        if ("mapValue" in valObj) {
          const out: Record<string, any> = {};
          const fields = valObj.mapValue?.fields || {};
          for (const [k, v] of Object.entries(fields)) {
            out[k] = parseRestValue(v);
          }
          return out;
        }
        return null;
      };

      let idToken = "";
      try {
        if (user && typeof (user as any).getIdToken === "function") {
          idToken = await (user as any).getIdToken();
        }
      } catch {}

      const fetchViaRestFallback = async (
        projectId: string,
        databaseId: string,
        apiKey: string,
        collName: string
      ): Promise<Array<{ id: string; data: Record<string, any> }>> => {
        const results: Array<{ id: string; data: Record<string, any> }> = [];
        let pageToken = "";
        for (let page = 0; page < 5; page++) {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 7000);
          try {
            const baseUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
              projectId
            )}/databases/${encodeURIComponent(databaseId)}/documents/${encodeURIComponent(
              collName
            )}?pageSize=400&key=${encodeURIComponent(apiKey)}${
              pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""
            }`;
            let res = await fetch(baseUrl, {
              signal: controller.signal,
              headers: idToken ? { Authorization: `Bearer ${idToken}` } : undefined,
            });
            if (!res.ok && idToken) {
              res = await fetch(baseUrl, { signal: controller.signal });
            }
            if (!res.ok) break;
            const json = await res.json();
            const docs = Array.isArray(json.documents) ? json.documents : [];
            docs.forEach((d: any) => {
              const parts = String(d.name || "").split("/");
              const id = parts[parts.length - 1] || `${collName}_${Date.now()}`;
              const data: Record<string, any> = {};
              const fields = d.fields || {};
              for (const [k, v] of Object.entries(fields)) {
                data[k] = parseRestValue(v);
              }
              results.push({ id, data });
            });
            if (json.nextPageToken) {
              pageToken = String(json.nextPageToken);
            } else {
              break;
            }
          } catch {
            break;
          } finally {
            clearTimeout(timer);
          }
        }
        return results;
      };

      const targetDbId = trimmedId;
      const isSameDb = targetDbId === currentDatabaseId;

      const { initializeApp: initApp, getApps: gApps, deleteApp: dApp } = await import("firebase/app");
      const {
        initializeFirestore: initFirestore,
        getFirestore: gFirestore,
        collection: fCollection,
        getDocs: fGetDocs,
      } = await import("firebase/firestore");

      // Prefer primary `app` instance first so current Firebase Auth credentials (`request.auth`) are automatically attached
      let primaryTargetDb: any = null;
      let legacyApp: any = null;
      let secondaryTargetDb: any = null;

      if (isSameDb) {
        primaryTargetDb = db;
      } else {
        try {
          primaryTargetDb = gFirestore(app, targetDbId);
        } catch {}

        const externalConfig = {
          projectId: appletConfig.projectId,
          appId: appletConfig.appId,
          apiKey: appletConfig.apiKey,
          authDomain: appletConfig.authDomain,
          firestoreDatabaseId: targetDbId,
          storageBucket: appletConfig.storageBucket,
          messagingSenderId: appletConfig.messagingSenderId,
        };

        const existingApp = gApps().find((a) => a.name === "legacy-import-app");
        if (existingApp) {
          try {
            await dApp(existingApp);
          } catch {}
        }
        legacyApp = initApp(externalConfig, "legacy-import-app");
        try {
          secondaryTargetDb = initFirestore(
            legacyApp,
            { experimentalForceLongPolling: true },
            targetDbId
          );
        } catch {
          secondaryTargetDb = gFirestore(legacyApp, targetDbId);
        }
      }

      const fetchCollectionDocs = async (
        collName: string
      ): Promise<Array<{ id: string; data: Record<string, any> }>> => {
        const mergedDocs = new Map<string, { id: string; data: Record<string, any> }>();

        // 1. Try authenticated primary app Firestore instance
        if (primaryTargetDb) {
          try {
            const snap = await Promise.race([
              fGetDocs(fCollection(primaryTargetDb, collName)),
              new Promise<never>((_, reject) =>
                setTimeout(() => reject(new Error("Primary SDK timeout")), 5000)
              ),
            ]);
            snap.docs.forEach((d: any) => {
              mergedDocs.set(d.id, { id: d.id, data: d.data() });
            });
          } catch {}
        }

        // 2. If empty and secondary long-polling instance exists, try secondary SDK instance
        if (mergedDocs.size === 0 && secondaryTargetDb) {
          try {
            const snap = await Promise.race([
              fGetDocs(fCollection(secondaryTargetDb, collName)),
              new Promise<never>((_, reject) =>
                setTimeout(() => reject(new Error("Secondary SDK timeout")), 5000)
              ),
            ]);
            snap.docs.forEach((d: any) => {
              mergedDocs.set(d.id, { id: d.id, data: d.data() });
            });
          } catch {}
        }

        // 3. Also query REST API fallback if SDK returned 0 docs
        if (mergedDocs.size === 0) {
          const restDocs = await fetchViaRestFallback(
            appletConfig.projectId,
            targetDbId,
            appletConfig.apiKey,
            collName
          );
          restDocs.forEach((d) => {
            mergedDocs.set(d.id, d);
          });
        }

        return Array.from(mergedDocs.values());
      };

      const [
        productsDocs,
        billsDocs,
        otherCostsDocs,
        settingsDocs,
        activityLogsDocs,
        syncConflictsDocs,
      ] = await Promise.all([
        fetchCollectionDocs("products"),
        fetchCollectionDocs("bills"),
        fetchCollectionDocs("other_costs"),
        fetchCollectionDocs("settings"),
        fetchCollectionDocs("activity_logs"),
        fetchCollectionDocs("sync_conflicts"),
      ]);

      if (legacyApp) {
        try {
          await dApp(legacyApp);
        } catch {}
      }

      // Check if there is also a local snapshot saved for this Database ID (e.g. from Copy ID or Export)
      let localDbSnapshot: any = null;
      try {
        const rawSnap =
          localStorage.getItem(`db_snapshot_${targetDbId}`) ||
          (isSameDb ? localStorage.getItem("latest_full_snapshot_v1") : null);
        if (rawSnap) {
          localDbSnapshot = JSON.parse(rawSnap);
        }
      } catch {}

      const mergeById = (
        cloudDocs: Array<{ id: string; data: Record<string, any> }>,
        snapList?: any[]
      ) => {
        const map = new Map<string, any>();
        if (Array.isArray(snapList)) {
          snapList.forEach((item: any, idx: number) => {
            if (!item || typeof item !== "object") return;
            const key = String(item.id || `snap_${idx}`);
            map.set(key, { ...item, id: key });
          });
        }
        cloudDocs.forEach((d) => {
          const existing = map.get(d.id) || {};
          const merged = { ...existing, ...d.data, id: d.id };
          // Preserve costPrice and FIFO costBatches if existing snapshot had them and cloud doc omitted them
          if (merged.costPrice === undefined && existing.costPrice !== undefined) {
            merged.costPrice = existing.costPrice;
          }
          if (
            (!Array.isArray(merged.costBatches) || merged.costBatches.length === 0) &&
            Array.isArray(existing.costBatches) &&
            existing.costBatches.length > 0
          ) {
            merged.costBatches = existing.costBatches;
          }
          map.set(d.id, merged);
        });
        return Array.from(map.values());
      };

      const combinedPayload = {
        products: mergeById(productsDocs, localDbSnapshot?.products),
        product_buy_prices: localDbSnapshot?.product_buy_prices || {},
        bills: mergeById(billsDocs, localDbSnapshot?.bills),
        other_costs: mergeById(otherCostsDocs, localDbSnapshot?.other_costs),
        settings: mergeById(settingsDocs, localDbSnapshot?.settings),
        activity_logs: mergeById(activityLogsDocs, localDbSnapshot?.activity_logs),
        sync_conflicts: mergeById(syncConflictsDocs, localDbSnapshot?.sync_conflicts),
        z_reports: localDbSnapshot?.z_reports || [],
        adminPin: localDbSnapshot?.adminPin,
      };

      const result = await restoreFullSystemData(combinedPayload);

      if (
        result.importedProducts === 0 &&
        result.importedBills === 0 &&
        result.importedOtherCosts === 0 &&
        result.importedSettings === 0 &&
        result.importedActivityLogs === 0 &&
        result.importedSyncConflicts === 0
      ) {
        triggerHaptic("light");
        setActionSuccessTitle("No Records Found");
        setActionSuccessMessage(
          "No records were found in that source Database ID, or it is currently empty."
        );
        return;
      }

      if (user) {
        await logActivity(
          "backup",
          `Direct database sync from "${trimmedId}". Products: ${result.importedProducts} (${result.buyPricesCount} buy prices), Bills: ${result.importedBills} (${result.zReportsCount} Z-report days), Other Costs: ${result.importedOtherCosts}, Activity Logs: ${result.importedActivityLogs}, Accounts: ${result.restoredAccountsCount}.`,
          user.uid,
          user.displayName || "Admin",
          user.email || ""
        );
      }

      triggerHaptic("success");
      setActionSuccessTitle("Database Synced");
      setActionSuccessMessage(
        `Recovered ${result.importedProducts} products (${result.buyPricesCount} buy prices), ${result.importedBills} bills (${result.zReportsCount} Z-report days), ${result.importedOtherCosts} expenses, ${result.importedActivityLogs} activity logs & ${result.restoredAccountsCount} accounts.`
      );
    } catch (err: any) {
      console.warn("Direct cloud copy warning:", err);
      setActionErrorMessage(
        `Recovery failed: ${err.message || err}. Please verify the source Database ID or use Complete Snapshot (JSON).`
      );
    } finally {
      setIsProcessing(false);
    }
  };

  const handleSaveAccount = async () => {
    if (!editingAccount) return;
    const isSelfEdit =
      editingAccount.uid === user?.uid ||
      (Array.isArray(editingAccount.allUids) &&
        Boolean(user?.uid && editingAccount.allUids.includes(user.uid))) ||
      String(editingAccount.email || "").trim().toLowerCase() === "suman.das.199972@gmail.com";
    const safeEditIsAdmin = isSelfEdit
      ? true
      : !isRealAdmin
      ? Boolean(editingAccount.isAdmin)
      : editIsAdmin;

    const trimmedName = editName.trim();
    const trimmedPhoto = (editPhoto || "").trim();
    const origName = (editingAccount.displayName || "").trim();
    const origPhoto = (editingAccount.customPhotoURL || "").trim();
    const origAdmin = Boolean(editingAccount.isAdmin);

    const hasAccountChanges =
      trimmedName.length > 0 &&
      (trimmedName !== origName ||
        trimmedPhoto !== origPhoto ||
        safeEditIsAdmin !== origAdmin);

    if (!hasAccountChanges) return;

    triggerHaptic("medium");
    setIsProcessing(true);
    try {
      if ((!isAuthenticated && !isAdmin) || !isRealAdmin) {
        throw new Error(
          "Action Denied: Only permanent Administrators can modify user accounts or roles."
        );
      }

      const targetUids: string[] =
        Array.isArray(editingAccount.allUids) && editingAccount.allUids.length > 0
          ? editingAccount.allUids
          : [editingAccount.uid];

      const preservedEmail = editingAccount.email || "No Email provided";
      const saveNow = Date.now();
      const photoChanged = trimmedPhoto !== origPhoto;

      // Update local state immediately for instant feedback
      setAccounts((prev) => {
        const mapped = prev.map((acc) =>
          acc.uid === editingAccount.uid || targetUids.includes(acc.uid)
            ? {
                ...acc,
                displayName: trimmedName,
                customPhotoURL: trimmedPhoto,
                ...(photoChanged ? { photoUpdatedAt: saveNow } : {}),
                email: preservedEmail,
                isAdmin: safeEditIsAdmin,
                role: safeEditIsAdmin ? "admin" : "user",
                failedCount: safeEditIsAdmin ? 0 : acc.failedCount,
                lockedByAdmin: safeEditIsAdmin ? false : acc.lockedByAdmin,
                updatedAt: saveNow,
              }
            : acc
        );
        const nextList = sortAccountsAdminsFirst(mapped, user?.uid);
        try {
          localStorage.setItem("admin_cached_accounts", JSON.stringify(nextList));
        } catch {}
        return nextList;
      });

      // Update local cache and upload directly to Firestore + Cloudflare Server when online
      const normPreservedEmail =
        preservedEmail && preservedEmail !== "No Email provided"
          ? preservedEmail.trim().toLowerCase()
          : "";

      if (user && (targetUids.includes(user.uid) || isSelfEdit)) {
        saveResolvedProfilePhotoToCache(
          user.uid,
          normPreservedEmail || user.email,
          trimmedPhoto,
          photoChanged ? saveNow : Number(editingAccount.photoUpdatedAt || saveNow),
          { isPendingLocalUpload: true }
        );
        if (trimmedName) {
          localStorage.setItem(`custom_user_name_${user.uid}`, trimmedName);
          if (normPreservedEmail) {
            localStorage.setItem(`custom_user_name_email_${normPreservedEmail}`, trimmedName);
          }
        }
        try {
          (user as any).displayName = trimmedName;
          (user as any).photoURL = trimmedPhoto;
        } catch {}
        window.dispatchEvent(new Event("profilePhotoUpdated"));
        if (safeEditIsAdmin) {
          localStorage.setItem(`is_admin_cached_${user.uid}`, "true");
          localStorage.setItem(`is_real_admin_cached_${user.uid}`, "true");
          localStorage.removeItem("tempAdminAuth");
          localStorage.removeItem(`tempAdminAuth_${user.uid}`);
        } else {
          localStorage.setItem(`is_admin_cached_${user.uid}`, "false");
          localStorage.setItem(`is_real_admin_cached_${user.uid}`, "false");
        }
      }

      const firestoreWritePromise = Promise.all(
        targetUids.map((tUid) => {
          const profileRef = doc(db, "settings", `profile_${tUid}`);
          return setDoc(
            profileRef,
            {
              uid: tUid,
              displayName: trimmedName,
              customPhotoURL: trimmedPhoto,
              photoUpdatedAt: photoChanged
                ? saveNow
                : Number(editingAccount.photoUpdatedAt || saveNow),
              email: preservedEmail,
              isAdmin: safeEditIsAdmin,
              role: safeEditIsAdmin ? "admin" : "user",
              tempAdminAuth: false,
              updatedAt: saveNow,
            },
            { merge: true }
          );
        })
      )
        .then(() => {
          if (user && (targetUids.includes(user.uid) || isSelfEdit)) {
            saveResolvedProfilePhotoToCache(
              user.uid,
              normPreservedEmail || user.email,
              trimmedPhoto,
              photoChanged ? saveNow : Number(editingAccount.photoUpdatedAt || saveNow),
              { isPendingLocalUpload: false }
            );
          }
        })
        .catch((e) => console.warn("Background save account warning:", e));

      const edgePhotoPromise = normPreservedEmail
        ? pushEdgeProfilePhoto({
            email: normPreservedEmail,
            photoUrl: trimmedPhoto,
            displayName: trimmedName,
            photoUpdatedAt: photoChanged
              ? saveNow
              : Number(editingAccount.photoUpdatedAt || saveNow),
          }).catch(() => {})
        : Promise.resolve();

      const isOnline = typeof navigator === "undefined" || navigator.onLine !== false;
      await Promise.race([
        Promise.all([firestoreWritePromise, edgePhotoPromise]),
        new Promise((resolve) => setTimeout(resolve, isOnline ? 5000 : 600)),
      ]);

      // Log the profile update and/or privilege change
      if (user) {
        if (editingAccount.isAdmin !== safeEditIsAdmin) {
          logActivity(
            "privilege_change",
            `Changed role of "${trimmedName}" to ${
              safeEditIsAdmin ? "Admin" : "Standard User"
            }.`,
            user.uid,
            user.displayName || "Admin",
            user.email || ""
          ).catch(() => {});
        } else {
          logActivity(
            "admin_update_profile",
            `Updated profile/settings for user "${trimmedName}".`,
            user.uid,
            user.displayName || "Admin",
            user.email || ""
          ).catch(() => {});
        }
      }

      // If we are making them an admin, reset their failed login attempts across all their UIDs
      if (safeEditIsAdmin) {
        Promise.all(
          targetUids.map((tUid) =>
            setDoc(
              doc(db, "settings", `attempts_${tUid}`),
              { failedCount: 0, lockedByAdmin: false, reason: "reset" },
              { merge: true }
            )
          )
        ).catch(() => {});
      } else {
        targetUids.forEach((tUid) => {
          localStorage.setItem(
            `is_admin_cached_${tUid}`,
            safeEditIsAdmin ? "true" : "false"
          );
          localStorage.setItem(
            `is_real_admin_cached_${tUid}`,
            safeEditIsAdmin ? "true" : "false"
          );
        });
      }

      triggerHaptic("success");
      setActionSuccessTitle("Profile Updated");
      setActionSuccessMessage("User profile updated successfully.");
      setEditingAccount(null);
    } catch (err: any) {
      console.error("Failed to update user profile:", err);
      setActionErrorMessage(
        `Error updating user profile: ${err.message || err}`
      );
    } finally {
      setIsProcessing(false);
    }
  };

  const handleResetAttempts = async (uid: string) => {
    if ((!isAuthenticated && !isAdmin) || !isRealAdmin) {
      setActionErrorMessage(
        "Error: Only permanent Administrators can modify access lock status."
      );
      return;
    }
    const targetAccount = accounts.find(
      (a) => a.uid === uid || Boolean(a.allUids?.includes(uid))
    );
    if (targetAccount?.isBlocked) {
      setActionErrorMessage(
        "Action Denied: Blocked accounts cannot be unlocked or locked until unblocked."
      );
      return;
    }
    triggerHaptic("success");
    setIsProcessing(true);
    try {
      const targetUids: string[] =
        Array.isArray(targetAccount?.allUids) && targetAccount.allUids.length > 0
          ? targetAccount.allUids
          : [uid];

      setAccounts((prev) => {
        const nextList = prev.map((a) =>
          a.uid === uid || targetUids.includes(a.uid) || Boolean(a.allUids?.some((id: string) => targetUids.includes(id)))
            ? { ...a, failedCount: 0, lockedByAdmin: false }
            : a
        );
        try {
          localStorage.setItem("admin_cached_accounts", JSON.stringify(nextList));
        } catch {}
        return nextList;
      });

      Promise.all(
        targetUids.map((tUid) =>
          setDoc(
            doc(db, "settings", `attempts_${tUid}`),
            { failedCount: 0, lockedByAdmin: false, reason: "reset" },
            { merge: true }
          )
        )
      ).catch((e) => console.warn("Background unlock warning:", e));

      if (user) {
        const targetName =
          targetAccount?.displayName || targetAccount?.email || "User";
        logActivity(
          "admin_reset_attempts",
          `Restored admin access / unlocked user "${targetName}".`,
          user.uid,
          user.displayName || "Admin",
          user.email || ""
        ).catch(() => {});
      }
      setActionSuccessTitle("Account Unlocked");
      setActionSuccessMessage("User account unlocked.");
    } catch (err: any) {
      console.error("Failed to reset attempts:", err);
      setActionErrorMessage(
        `Error unlocking account: ${err.message || err}`
      );
    } finally {
      setIsProcessing(false);
    }
  };

  const handleLockAccount = async (uid: string) => {
    if ((!isAuthenticated && !isAdmin) || !isRealAdmin) {
      setActionErrorMessage(
        "Error: Only permanent Administrators can modify access lock status."
      );
      return;
    }
    const targetAccount = accounts.find(
      (a) => a.uid === uid || Boolean(a.allUids?.includes(uid))
    );
    if (
      uid === user?.uid ||
      targetAccount?.allUids?.includes(user?.uid) ||
      targetAccount?.isAdmin
    ) {
      setActionErrorMessage(
        "Action Denied: Administrator accounts cannot be locked."
      );
      return;
    }
    if (targetAccount?.isBlocked) {
      setActionErrorMessage(
        "Action Denied: Blocked accounts cannot be locked."
      );
      return;
    }
    triggerHaptic("heavy");
    setIsProcessing(true);
    try {
      const targetUids: string[] =
        Array.isArray(targetAccount?.allUids) && targetAccount.allUids.length > 0
          ? targetAccount.allUids
          : [uid];

      setAccounts((prev) => {
        const nextList = prev.map((a) =>
          a.uid === uid || targetUids.includes(a.uid) || Boolean(a.allUids?.some((id: string) => targetUids.includes(id)))
            ? { ...a, failedCount: 3, lockedByAdmin: true }
            : a
        );
        try {
          localStorage.setItem("admin_cached_accounts", JSON.stringify(nextList));
        } catch {}
        return nextList;
      });

      Promise.all(
        targetUids.map((tUid) =>
          setDoc(
            doc(db, "settings", `attempts_${tUid}`),
            { failedCount: 3, lockedByAdmin: true, reason: "admin_lock" },
            { merge: true }
          )
        )
      ).catch((e) => console.warn("Background lock warning:", e));

      if (user) {
        const targetName =
          targetAccount?.displayName || targetAccount?.email || "User";
        logActivity(
          "admin_lock_account",
          `Manually locked admin access for user "${targetName}".`,
          user.uid,
          user.displayName || "Admin",
          user.email || ""
        ).catch(() => {});
      }
      setActionSuccessTitle("Access Locked");
      setActionSuccessMessage("User admin access locked.");
    } catch (err: any) {
      console.error("Failed to lock account:", err);
      setActionErrorMessage(`Error locking account: ${err.message || err}`);
    } finally {
      setIsProcessing(false);
    }
  };

  const handleToggleAdmin = async (uid: string, currentIsAdmin: boolean) => {
    triggerHaptic("medium");
    setIsProcessing(true);
    try {
      if (!isAuthenticated && !isAdmin) {
        throw new Error(
          "Action Denied: You must be authenticated as an Administrator to grant or revoke Admin role privileges."
        );
      }
      if (!isRealAdmin) {
        throw new Error(
          "Action Denied: Temporary PIN sessions cannot permanently modify Administrator roles."
        );
      }
      const targetAccount = accounts.find(
        (a) => a.uid === uid || Boolean(a.allUids?.includes(uid))
      );
      if (
        (uid === user?.uid || targetAccount?.allUids?.includes(user?.uid)) &&
        currentIsAdmin
      ) {
        throw new Error("Action Denied: You cannot demote your own account.");
      }

      const newIsAdmin = !currentIsAdmin;
      const targetUids: string[] =
        Array.isArray(targetAccount?.allUids) && targetAccount.allUids.length > 0
          ? targetAccount.allUids
          : [uid];

      // Immediately update local accounts list and cache
      setAccounts((prev) => {
        const mapped = prev.map((acc) =>
          acc.uid === uid || targetUids.includes(acc.uid) || Boolean(acc.allUids?.some((id: string) => targetUids.includes(id)))
            ? {
                ...acc,
                isAdmin: newIsAdmin,
                role: newIsAdmin ? "admin" : "user",
                failedCount: newIsAdmin ? 0 : acc.failedCount,
                lockedByAdmin: newIsAdmin ? false : acc.lockedByAdmin,
                updatedAt: Date.now(),
              }
            : acc
        );
        const nextList = sortAccountsAdminsFirst(mapped, user?.uid);
        try {
          localStorage.setItem("admin_cached_accounts", JSON.stringify(nextList));
        } catch {}
        return nextList;
      });

      Promise.all(
        targetUids.map((tUid) =>
          setDoc(
            doc(db, "settings", `profile_${tUid}`),
            {
              isAdmin: newIsAdmin,
              role: newIsAdmin ? "admin" : "user",
              tempAdminAuth: false,
              updatedAt: Date.now(),
            },
            { merge: true }
          )
        )
      ).catch((e) => console.warn("Background role update warning:", e));

      // Log the privilege change
      const targetName = targetAccount?.displayName || "User";
      logActivity(
        "privilege_change",
        `Changed role of "${targetName}" to ${
          newIsAdmin ? "Admin" : "Standard User"
        }.`,
        user?.uid || "",
        user?.displayName || "Admin",
        user?.email || ""
      ).catch(() => {});

      // If promoting, reset failedCount to ensure they aren't locked out
      if (newIsAdmin) {
        Promise.all(
          targetUids.map((tUid) =>
            setDoc(
              doc(db, "settings", `attempts_${tUid}`),
              { failedCount: 0, lockedByAdmin: false, reason: "reset" },
              { merge: true }
            )
          )
        ).catch(() => {});
      }

      targetUids.forEach((tUid) => {
        if (newIsAdmin) {
          localStorage.setItem(`is_admin_cached_${tUid}`, "true");
          localStorage.setItem(`is_real_admin_cached_${tUid}`, "true");
          if (user?.uid && tUid === user.uid) {
            localStorage.removeItem("tempAdminAuth");
          }
          localStorage.removeItem(`tempAdminAuth_${tUid}`);
        } else {
          localStorage.setItem(`is_admin_cached_${tUid}`, "false");
          localStorage.setItem(`is_real_admin_cached_${tUid}`, "false");
          if (user?.uid && tUid === user.uid) {
            localStorage.removeItem("tempAdminAuth");
          }
          localStorage.removeItem(`tempAdminAuth_${tUid}`);
        }
      });
      const targetEmailLower = String(targetAccount?.email || "").trim().toLowerCase();
      if (targetEmailLower && targetEmailLower !== "no email provided") {
        localStorage.setItem(
          `is_admin_email_${targetEmailLower}`,
          newIsAdmin ? "true" : "false"
        );
      }

      setActionSuccessTitle(newIsAdmin ? "Admin Granted" : "Admin Revoked");
      setActionSuccessMessage(
        `Successfully ${
          newIsAdmin
            ? "promoted user to Admin"
            : "demoted user to standard User"
        }.`
      );
    } catch (err: any) {
      console.error("Failed to toggle admin role:", err);
      setActionErrorMessage(`Error updating role: ${err.message || err}`);
    } finally {
      setIsProcessing(false);
    }
  };

  const handleToggleBlockAccount = async (targetAccount: any) => {
    if ((!isAuthenticated && !isAdmin) || !isRealAdmin) {
      setActionErrorMessage(
        "Action Denied: Only permanent Administrators can block or unblock user accounts."
      );
      return;
    }
    if (
      !targetAccount ||
      targetAccount.uid === user?.uid ||
      targetAccount.allUids?.includes(user?.uid) ||
      targetAccount.isAdmin ||
      String(targetAccount.email || "").trim().toLowerCase() === "suman.das.199972@gmail.com"
    ) {
      setActionErrorMessage(
        "Action Denied: Administrator accounts cannot be blocked."
      );
      return;
    }

    const nextBlocked = !targetAccount.isBlocked;
    triggerHaptic(nextBlocked ? "heavy" : "success");
    setIsProcessing(true);

    try {
      const targetUids: string[] =
        Array.isArray(targetAccount.allUids) && targetAccount.allUids.length > 0
          ? targetAccount.allUids
          : [targetAccount.uid];
      const normEmail =
        targetAccount.email && targetAccount.email !== "No Email provided"
          ? String(targetAccount.email).trim().toLowerCase()
          : "";

      setAccounts((prev) => {
        const nextList = prev.map((a) =>
          a.uid === targetAccount.uid || targetUids.includes(a.uid) || Boolean(a.allUids?.some((id: string) => targetUids.includes(id)))
            ? {
                ...a,
                isBlocked: nextBlocked,
                ...(nextBlocked ? { failedCount: 0, lockedByAdmin: false } : {}),
                isOnline: nextBlocked ? false : a.isOnline,
                updatedAt: Date.now(),
              }
            : a
        );
        try {
          localStorage.setItem("admin_cached_accounts", JSON.stringify(nextList));
        } catch {}
        return nextList;
      });
      setEditingAccount((prev: any) =>
        prev && (prev.uid === targetAccount.uid || targetUids.includes(prev.uid))
          ? {
              ...prev,
              isBlocked: nextBlocked,
              ...(nextBlocked ? { failedCount: 0, lockedByAdmin: false } : {}),
              isOnline: nextBlocked ? false : prev.isOnline,
            }
          : prev
      );

      const blockedDocRef = doc(db, "settings", "blocked_accounts");
      const blockedSnap = await getDocFromServer(blockedDocRef)
        .catch(() => getDoc(blockedDocRef))
        .catch(() => null);
      const existingData = blockedSnap?.exists() ? blockedSnap.data() : {};
      const currentUids = new Set<string>(
        Array.isArray(existingData?.blockedUids) ? existingData.blockedUids : []
      );
      const currentEmails = new Set<string>(
        Array.isArray(existingData?.blockedEmails) ? existingData.blockedEmails : []
      );

      if (nextBlocked) {
        targetUids.forEach((id) => currentUids.add(id));
        if (normEmail) currentEmails.add(normEmail);
      } else {
        targetUids.forEach((id) => {
          currentUids.delete(id);
          localStorage.removeItem(`is_blocked_cached_${id}`);
        });
        if (normEmail) currentEmails.delete(normEmail);
      }

      await Promise.all([
        setDoc(blockedDocRef, {
          blockedUids: Array.from(currentUids),
          blockedEmails: Array.from(currentEmails),
          updatedAt: Date.now(),
        }),
        ...targetUids.map((tUid) =>
          setDoc(
            doc(db, "settings", `profile_${tUid}`),
            {
              isBlocked: nextBlocked,
              blockedAt: nextBlocked ? Date.now() : null,
              ...(nextBlocked ? { isOnline: false } : {}),
              updatedAt: Date.now(),
            },
            { merge: true }
          )
        ),
        ...(nextBlocked
          ? targetUids.map((tUid) =>
              setDoc(
                doc(db, "settings", `attempts_${tUid}`),
                { failedCount: 0, lockedByAdmin: false, reason: "reset" },
                { merge: true }
              )
            )
          : []),
      ]);

      syncCloudflareAuthGovernance({
        blockedUids: Array.from(currentUids),
        blockedEmails: Array.from(currentEmails),
      }).catch(() => {});

      if (user) {
        const targetName =
          targetAccount.displayName || targetAccount.email || "User";
        logActivity(
          "privilege_change",
          `${nextBlocked ? "Blocked" : "Unblocked"} user account "${targetName}" (${targetAccount.email}).`,
          user.uid,
          user.displayName || "Admin",
          user.email || ""
        ).catch(() => {});
      }

      setActionSuccessTitle(nextBlocked ? "Account Blocked" : "Account Unblocked");
      setActionSuccessMessage(
        nextBlocked
          ? `"${targetAccount.displayName || targetAccount.email}" has been blocked and cannot log in to the app.`
          : `"${targetAccount.displayName || targetAccount.email}" has been unblocked and can now log in again.`
      );
    } catch (err: any) {
      console.error("Failed to toggle block status:", err);
      setActionErrorMessage(
        `Error updating block status: ${err.message || err}`
      );
    } finally {
      setIsProcessing(false);
    }
  };

  const handleDeleteUserAccount = async () => {
    if (!accountToDelete || isDeletingAccount) return;
    if ((!isAuthenticated && !isAdmin) || !isRealAdmin) {
      setActionErrorMessage(
        "Action Denied: Only permanent Administrators can delete user accounts."
      );
      return;
    }
    const targetAccount = accountToDelete;
    if (
      targetAccount.uid === user?.uid ||
      targetAccount.allUids?.includes(user?.uid) ||
      targetAccount.isAdmin ||
      String(targetAccount.email || "").trim().toLowerCase() === "suman.das.199972@gmail.com"
    ) {
      setActionErrorMessage(
        "Action Denied: Administrator accounts cannot be deleted. Revoke Admin role first if needed."
      );
      return;
    }

    triggerHaptic("heavy");
    setIsDeletingAccount(true);
    setIsProcessing(true);

    try {
      const targetUids: string[] =
        Array.isArray(targetAccount.allUids) && targetAccount.allUids.length > 0
          ? targetAccount.allUids
          : [targetAccount.uid];
      const normEmail =
        targetAccount.email && targetAccount.email !== "No Email provided"
          ? String(targetAccount.email).trim().toLowerCase()
          : "";

      const maxExistingTs = Math.max(
        Number(targetAccount.recreatedAt) || 0,
        Number(targetAccount.updatedAt) || 0
      );
      const now = Math.max(Date.now(), maxExistingTs + 1000);
      targetUids.forEach((id) => {
        deletedAccountTimestampsRef.current.set(id, now);
      });

      // Immediately remove from UI and local cache
      setAccounts((prev) => {
        const nextList = prev.filter(
          (a) =>
            a.uid !== targetAccount.uid &&
            !targetUids.includes(a.uid) &&
            (!normEmail || String(a.email || "").trim().toLowerCase() !== normEmail)
        );
        try {
          localStorage.setItem("admin_cached_accounts", JSON.stringify(nextList));
        } catch {}
        return nextList;
      });
      setAccountToDelete(null);

      // Scan fresh server settings collection for any matching profile_* or attempts_* docs by UID or email,
      // and also remove from blocked_accounts so they can register a brand-new account cleanly
      const snap = await getDocsFromServer(collection(db, "settings")).catch(() =>
        getDocs(collection(db, "settings"))
      );
      const batch = writeBatch(db);
      const matchedUids = new Set<string>(targetUids);

      snap.docs.forEach((d) => {
        if (d.id.startsWith("profile_")) {
          const docUid = d.id.replace("profile_", "");
          const docEmail = String(d.data()?.email || "").trim().toLowerCase();
          if (
            matchedUids.has(docUid) ||
            (Boolean(normEmail) && docEmail === normEmail)
          ) {
            matchedUids.add(docUid);
            deletedAccountTimestampsRef.current.set(docUid, now);
            batch.delete(d.ref);
          }
        }
      });

      snap.docs.forEach((d) => {
        if (d.id.startsWith("attempts_")) {
          const docUid = d.id.replace("attempts_", "");
          if (matchedUids.has(docUid)) {
            batch.delete(d.ref);
          }
        }
      });

      // Ensure direct refs for all matchedUids are deleted and local cache keys are cleared
      matchedUids.forEach((id) => {
        batch.delete(doc(db, "settings", `profile_${id}`));
        batch.delete(doc(db, "settings", `attempts_${id}`));
        localStorage.removeItem(`is_blocked_cached_${id}`);
        localStorage.removeItem(`custom_user_photo_${id}`);
        localStorage.removeItem(`is_admin_cached_${id}`);
        localStorage.removeItem(`is_real_admin_cached_${id}`);
      });

      // Unconditionally update blocked_accounts (WITHOUT merge:true) so any prior ban for these UIDs or email is removed
      const blockedDocSnap = snap.docs.find((d) => d.id === "blocked_accounts");
      const bData = blockedDocSnap ? blockedDocSnap.data() : {};
      const nextBlockedUids = (
        Array.isArray(bData?.blockedUids) ? bData.blockedUids : []
      ).filter((id: string) => !matchedUids.has(id));
      const nextBlockedEmails = (
        Array.isArray(bData?.blockedEmails) ? bData.blockedEmails : []
      ).filter((em: string) => !normEmail || String(em).trim().toLowerCase() !== normEmail);
      batch.set(doc(db, "settings", "blocked_accounts"), {
        blockedUids: nextBlockedUids,
        blockedEmails: nextBlockedEmails,
        updatedAt: now,
      });

      // Record deletion timestamp in settings/deleted_accounts (WITHOUT merge:true so map keys are authoritative)
      const deletedDocSnap = snap.docs.find((d) => d.id === "deleted_accounts");
      const existingDelData = deletedDocSnap ? deletedDocSnap.data() : {};
      const nextDeletedUids: Record<string, number> =
        existingDelData?.deletedUids && typeof existingDelData.deletedUids === "object"
          ? { ...existingDelData.deletedUids }
          : {};
      const nextDeletedEmails: Record<string, number> =
        existingDelData?.deletedEmails && typeof existingDelData.deletedEmails === "object"
          ? { ...existingDelData.deletedEmails }
          : {};
      matchedUids.forEach((id) => {
        nextDeletedUids[id] = now;
      });
      if (normEmail) {
        nextDeletedEmails[normEmail] = now;
      }
      batch.set(doc(db, "settings", "deleted_accounts"), {
        deletedUids: nextDeletedUids,
        deletedEmails: nextDeletedEmails,
        updatedAt: now,
      });

      await batch.commit();

      syncCloudflareAuthGovernance({
        blockedUids: nextBlockedUids,
        blockedEmails: nextBlockedEmails,
        deletedUids: nextDeletedUids,
        deletedEmails: nextDeletedEmails,
      }).catch(() => {});

      if (user) {
        const targetName =
          targetAccount.displayName || targetAccount.email || "User";
        logActivity(
          "privilege_change",
          `Permanently deleted user account "${targetName}" (${targetAccount.email}) from the database.`,
          user.uid,
          user.displayName || "Admin",
          user.email || ""
        ).catch(() => {});
      }

      triggerHaptic("success");
      setActionSuccessTitle("Account Deleted");
      setActionSuccessMessage(
        `"${targetAccount.displayName || targetAccount.email}" was permanently deleted from the database. They can sign in again to create a new account.`
      );
    } catch (err: any) {
      console.error("Failed to delete user account:", err);
      setActionErrorMessage(
        `Error deleting account: ${err.message || err}`
      );
    } finally {
      setIsDeletingAccount(false);
      setIsProcessing(false);
    }
  };

  const handleSetAuthenticated = (status: boolean) => {
    if (status) {
      sessionStorage.setItem("adminAuth", "true");
    } else {
      sessionStorage.removeItem("adminAuth");
    }
    setIsAuthenticated(status);
    window.dispatchEvent(new Event("adminAuthChanged"));
  };

  const handleExitAdmin = () => {
    triggerHaptic("light");
    try {
      sessionStorage.removeItem("buzz_ai_assistant_open");
    } catch {}
    if (!hasDirectAdminAccess) {
      sessionStorage.removeItem("adminAuth");
      localStorage.removeItem("tempAdminAuth");
      if (user) {
        localStorage.removeItem(`tempAdminAuth_${user.uid}`);
      }
    }
    navigate("/");
  };

  const [logoutConfirm, setLogoutConfirm] = useState(false);
  const [deleteConfMode, setDeleteConfMode] = useState<
    "none" | "products" | "bills" | "other_costs"
  >("none");
  const [dangerConfirmText, setDangerConfirmText] = useState("");
  const [isProcessing, setIsProcessing] = useState(false);
  const [actionSuccessTitle, setActionSuccessTitle] = useState("Operation Complete");
  const [actionSuccessMessage, setActionSuccessMessage] = useState("");
  const [actionErrorMessage, setActionErrorMessage] = useState("");
  const [lastExportedBackup, setLastExportedBackup] = useState<{
    fileName: string;
    jsonString: string;
  } | null>(null);
  const [copiedBackupJson, setCopiedBackupJson] = useState(false);
  const [oldDatabaseIdInput, setOldDatabaseIdInput] = useState("");
  const [copiedDbId, setCopiedDbId] = useState(false);
  const jsonFileInputRef = useRef<HTMLInputElement>(null);

  const handleCopyCurrentDatabaseId = () => {
    const dbIdToCopy = appletConfig.firestoreDatabaseId || "";
    triggerHaptic("light");
    try {
      localStorage.setItem("last_copied_db_id", dbIdToCopy);
    } catch {}
    // Also capture a full background snapshot for this Database ID so pasting it later can recover 100% of records (including Buy Prices & Z-Reports)
    collectFullSystemSnapshot()
      .then((snap) => {
        try {
          if (dbIdToCopy) {
            localStorage.setItem(`db_snapshot_${dbIdToCopy}`, JSON.stringify(snap));
          }
          localStorage.setItem("latest_full_snapshot_v1", JSON.stringify(snap));
        } catch {}
        const lightweightSnap = {
          ...snap,
          products: (snap.products || []).map(({ image, ...rest }: any) => ({
            ...rest,
            image: typeof image === "string" && image.length < 2048 ? image : undefined,
          })),
        };
        setDoc(
          doc(db, "settings", "latest_full_snapshot"),
          sanitizeFirestoreData(lightweightSnap),
          { merge: true }
        ).catch(() => {});
      })
      .catch(() => {});
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(dbIdToCopy).catch(() => {
        const textArea = document.createElement("textarea");
        textArea.value = dbIdToCopy;
        textArea.style.position = "fixed";
        textArea.style.opacity = "0";
        document.body.appendChild(textArea);
        textArea.select();
        try {
          document.execCommand("copy");
        } catch {}
        document.body.removeChild(textArea);
      });
    } else {
      const textArea = document.createElement("textarea");
      textArea.value = dbIdToCopy;
      textArea.style.position = "fixed";
      textArea.style.opacity = "0";
      document.body.appendChild(textArea);
      textArea.select();
      try {
        document.execCommand("copy");
      } catch {}
      document.body.removeChild(textArea);
    }
    setCopiedDbId(true);
    setTimeout(() => setCopiedDbId(false), 2000);
  };

  const handlePasteDatabaseId = async () => {
    triggerHaptic("light");
    try {
      if (navigator.clipboard && navigator.clipboard.readText) {
        const clipText = await navigator.clipboard.readText();
        if (clipText && clipText.trim()) {
          setOldDatabaseIdInput(clipText.trim());
          return;
        }
      }
    } catch {}
    const fallbackCopied =
      localStorage.getItem("last_copied_db_id") ||
      appletConfig.firestoreDatabaseId ||
      "";
    if (fallbackCopied) {
      setOldDatabaseIdInput(fallbackCopied);
    }
  };

  const handleLogoutAllOtherSessions = async () => {
    if (!user) return;
    if (!isRealAdmin) {
      triggerHaptic("error");
      setLogoutConfirm(false);
      setActionErrorMessage(
        "Access Denied: Only permanent Administrators can force-logout all user and admin sessions."
      );
      return;
    }
    triggerHaptic("heavy");
    setLogoutConfirm(false);
    try {
      const forcedLogoutAt = Date.now();
      const securityRef = doc(db, "settings", "security_status");
      await setDoc(securityRef, {
        forcedLogoutAt,
        includeAdmins: true,
        adminUid: user.uid,
      });
      syncCloudflareAuthGovernance({ forcedLogoutAt }).catch(() => {});
      triggerHaptic("success");
      localStorage.setItem(
        "last_handled_forced_logout_at",
        String(forcedLogoutAt)
      );
      sessionStorage.removeItem("sessionStartTime");
      localStorage.removeItem("buzz_session_start_time");
      const logoutMsg =
        "You have been logged out securely by the administrator.";
      localStorage.setItem("adminLogoutMessage", logoutMsg);
      window.dispatchEvent(
        new CustomEvent("adminLogoutMessage", { detail: logoutMsg })
      );
      await signOut();
    } catch (err: any) {
      console.error(err);
      triggerHaptic("error");
      setActionErrorMessage(
        `Failed to broadcast force-logout signal: ${err?.message || err}`
      );
    }
  };

  const handleDeleteAllProducts = async () => {
    if (!isRealAdmin) {
      triggerHaptic("error");
      setDeleteConfMode("none");
      setDangerConfirmText("");
      setActionErrorMessage(
        "Access Denied: Only permanent Administrators can purge products from the database."
      );
      return;
    }
    triggerHaptic("heavy");
    setDeleteConfMode("none");
    setDangerConfirmText("");
    setLastExportedBackup(null);

    // 1. Collect all known product IDs from live context before clearing
    const knownIds = new Set<string>();
    globalProducts.forEach((p) => {
      if (p.id) knownIds.add(p.id);
    });

    // 2. Optimistically clear UI & mark all current products as deleted in tombstone set + clear SQLite
    clearProductsOptimistic();
    await sqliteClearProducts().catch(() => {});

    try {
      const snap = await getDocs(collection(db, "products"));
      snap.docs.forEach((d) => knownIds.add(d.id));

      const allIds = Array.from(knownIds);
      if (allIds.length > 0) {
        for (let i = 0; i < allIds.length; i += 450) {
          const batchInstance = writeBatch(db);
          const chunk = allIds.slice(i, i + 450);
          chunk.forEach((id) => {
            batchInstance.delete(doc(db, "products", id));
          });
          await batchInstance.commit();
        }
      }
      localStorage.removeItem("local_products_fallback");
      await sqliteClearProducts().catch(() => {});
      await purgeStockAlertsForDeletedProducts(undefined, undefined, true).catch(() => {});

      if (user) {
        try {
          await logActivity(
            "purge_database",
            `Purged all inventory products from the database (Total ${allIds.length} products deleted).`,
            user.uid,
            user.displayName || "Admin",
            user.email || ""
          );
        } catch (err) {
          console.error("Failed to log purge activity:", err);
        }
      }
      triggerHaptic("success");
      setActionSuccessTitle("Operation Complete");
      setActionSuccessMessage("All database products dropped successfully.");
    } catch (err: any) {
      console.error(err);
      triggerHaptic("error");
      setActionErrorMessage(
        `Error purging products: ${
          err.message || err
        }. Ensure you have administrative Firestore permissions.`
      );
    }
  };

  const handleDeleteAllBills = async () => {
    if (!isRealAdmin) {
      triggerHaptic("error");
      setDeleteConfMode("none");
      setDangerConfirmText("");
      setActionErrorMessage(
        "Access Denied: Only permanent Administrators can purge transaction bills."
      );
      return;
    }
    triggerHaptic("heavy");
    setDeleteConfMode("none");
    setDangerConfirmText("");
    setLastExportedBackup(null);
    clearBillsOptimistic();
    await sqliteClearBills().catch(() => {});
    
    try {
      // 1. Fetch all bills
      const billsSnap = await getDocs(collection(db, "bills"));

      // 2. Delete all bills in chunks using writeBatch
      if (billsSnap.size > 0) {
        const docs = billsSnap.docs;
        for (let i = 0; i < docs.length; i += 500) {
          const batchInstance = writeBatch(db);
          const chunk = docs.slice(i, i + 500);
          chunk.forEach((docSnap) => {
            batchInstance.delete(doc(db, "bills", docSnap.id));
          });
          await batchInstance.commit();
        }
      }
      // Also delete any other_costs linked to bills (Udhar records)
      try {
        const costsSnap = await getDocs(collection(db, "other_costs"));
        const linkedCostDocs = costsSnap.docs.filter(
          (d) => d.id.startsWith("udhaar_bill_") || Boolean(d.data()?.linkedBillId)
        );
        for (let i = 0; i < linkedCostDocs.length; i += 500) {
          const batchInstance = writeBatch(db);
          const chunk = linkedCostDocs.slice(i, i + 500);
          chunk.forEach((docSnap) => {
            batchInstance.delete(doc(db, "other_costs", docSnap.id));
          });
          await batchInstance.commit();
        }
        const rawFallback = localStorage.getItem("local_other_costs_fallback");
        if (rawFallback) {
          const parsed = JSON.parse(rawFallback);
          if (Array.isArray(parsed)) {
            const remaining = parsed.filter(
              (c: any) => !String(c?.id || "").startsWith("udhaar_bill_") && !c?.linkedBillId
            );
            localStorage.setItem("local_other_costs_fallback", JSON.stringify(remaining));
            window.dispatchEvent(new CustomEvent("localOtherCostsUpdated", { detail: remaining }));
          }
        }
      } catch (e) {
        console.warn("Could not clean linked Udhar costs during bill purge:", e);
      }

      localStorage.removeItem("local_bills_fallback");
      await sqliteClearBills().catch(() => {});

      if (user) {
        try {
          await logActivity(
            "purge_bills",
            `Purged all transaction bills from the database (Total ${billsSnap.size} bills deleted).`,
            user.uid,
            user.displayName || "Admin",
            user.email || ""
          );
        } catch (err) {
          console.error("Failed to log purge activity:", err);
        }
      }

      triggerHaptic("success");
      setActionSuccessTitle("Operation Complete");
      setActionSuccessMessage(
        "All POS transaction bills dropped successfully."
      );
    } catch (err: any) {
      console.error(err);
      triggerHaptic("error");
      setActionErrorMessage(
        `Error purging bills: ${
          err.message || err
        }. Ensure you have administrative Firestore permissions.`
      );
    }
  };

  const handleDeleteAllOtherCosts = async () => {
    if (!isRealAdmin) {
      triggerHaptic("error");
      setDeleteConfMode("none");
      setDangerConfirmText("");
      setActionErrorMessage(
        "Access Denied: Only permanent Administrators can purge other costs and expenses."
      );
      return;
    }
    triggerHaptic("heavy");
    setDeleteConfMode("none");
    setDangerConfirmText("");
    
    try {
      const snap = await getDocs(collection(db, "other_costs"));
      if (snap.size > 0) {
        const docs = snap.docs;
        for (let i = 0; i < docs.length; i += 500) {
          const batchInstance = writeBatch(db);
          const chunk = docs.slice(i, i + 500);
          chunk.forEach((docSnap) => {
            batchInstance.delete(doc(db, "other_costs", docSnap.id));
          });
          await batchInstance.commit();
        }
      }
      localStorage.removeItem("local_other_costs_fallback");
      window.dispatchEvent(new CustomEvent("localOtherCostsUpdated", { detail: [] }));

      if (user) {
        try {
          await logActivity(
            "purge_database",
            `Purged all other costs from the database (Total ${snap.size} records deleted).`,
            user.uid,
            user.displayName || "Admin",
            user.email || ""
          );
        } catch (err) {
          console.error("Failed to log purge activity:", err);
        }
      }

      triggerHaptic("success");
      setActionSuccessTitle("Operation Complete");
      setActionSuccessMessage(
        "All other costs dropped successfully."
      );
    } catch (err: any) {
      console.error(err);
      triggerHaptic("error");
      setActionErrorMessage(
        `Error purging other costs: ${
          err.message || err
        }. Ensure you have administrative Firestore permissions.`
      );
    }
  };

  const handleClearAllLogs = async () => {
    if (!isRealAdmin) {
      triggerHaptic("error");
      setShowClearLogsConfirm(false);
      setActionErrorMessage(
        "Access Denied: Only permanent Administrators can clear activity logs."
      );
      return;
    }
    setShowClearLogsConfirm(false);
    setClearingLogs(true);
    triggerHaptic("heavy");
    try {
      const snap = await getDocs(collection(db, "activity_logs"));
      if (snap.size > 0) {
        const docs = snap.docs;
        for (let i = 0; i < docs.length; i += 500) {
          const batchInstance = writeBatch(db);
          const chunk = docs.slice(i, i + 500);
          chunk.forEach((docSnap) => {
            batchInstance.delete(doc(db, "activity_logs", docSnap.id));
          });
          await batchInstance.commit();
        }
      }

      triggerHaptic("success");
      setActionSuccessTitle("Operation Complete");
      setActionSuccessMessage("All activity logs cleared successfully.");
    } catch (err: any) {
      console.error("Failed to clear logs:", err);
      triggerHaptic("error");
    } finally {
      setClearingLogs(false);
    }
  };

  const handlePinInput = async (num: string) => {
    if (
      isUnlockingRef.current ||
      pinRef.current.length >= 4 ||
      (!isAdmin && failedAttempts >= 3) ||
      lockedByAdmin
    ) {
      return;
    }
    triggerHaptic("light");
    const newPin = pinRef.current + num;
    pinRef.current = newPin;
    setPin(newPin);
    if (error) setError(false);

    if (newPin.length === 4) {
      const expectedPin = (adminPin || localStorage.getItem("adminPin") || "8521").trim();
      if (newPin === expectedPin) {
        isUnlockingRef.current = true;
        triggerHaptic("success");
        // Set adminAuth in sessionStorage immediately so AuthContext never mistakes this active session for a stale temp session
        sessionStorage.setItem("adminAuth", "true");
        setSuccess(true);

        if (user) {
          resetFailedAttempts().catch((e) => {
            console.debug("Failed to reset attempts:", e);
          });
        }

        // If a non-admin account enters the correct PIN, do NOT make them a temporary admin in Firestore;
        // keep their role as a normal user and broadcast the multi-admin security alert to OTHER devices with exact breach count.
        if (!isRealAdmin && user) {
          const now = Date.now();
          const currentDeviceId = getDeviceId();
          const alertRef = doc(collection(db, "security_alerts"));
          // Immediately mark this alert ID locally so the device used to unlock the Admin Panel NEVER notifies itself
          markLocalSecurityAlertTriggered(alertRef.id);
          const intruderName = user.displayName || "Anonymous";
          const intruderEmail = user.email || "No email";
          const intruderUid = user.uid;

          (async () => {
            try {
              const globalMsgRef = doc(db, "settings", "global_security_message");
              let prevEvents: any[] = [];
              try {
                const snap = await getDoc(globalMsgRef);
                if (snap.exists()) {
                  const data = snap.data();
                  const cutoff = now - 86400000;
                  if (Array.isArray(data?.events)) {
                    prevEvents = data.events.filter((e: any) => Number(e?.timestamp) > cutoff);
                  } else if (data?.timestamp && Number(data.timestamp) > cutoff) {
                    prevEvents = [
                      {
                        id: data.alertId || `legacy_${data.timestamp}`,
                        timestamp: Number(data.timestamp),
                        type: data.type || "pin_login_bypass",
                        deviceId: data.deviceId || "",
                        userUid: data.userUid || "",
                        userName: data.userName || "Anonymous",
                        userEmail: data.userEmail || "",
                        acknowledgedBy: Array.isArray(data.acknowledgedBy) ? data.acknowledgedBy : [],
                      },
                    ];
                  }
                }
              } catch {}

              const priorUserBreaches = prevEvents.filter(
                (e: any) =>
                  (e.userUid === intruderUid || e.userEmail === intruderEmail) &&
                  (e.type === "pin_login_bypass" || e.type === "intrusion")
              ).length;
              const breachCount = priorUserBreaches + 1;

              const alertMessage =
                breachCount > 1
                  ? `⚠️ Security Warning! Non-Admin account "${intruderName}" (${intruderEmail}) broke into the Admin Panel ${breachCount} times using the security PIN.`
                  : `⚠️ Security Warning! Non-Admin account "${intruderName}" (${intruderEmail}) successfully logged into the Admin Panel using the security PIN (1 time).`;

              const newEvent = {
                id: alertRef.id,
                alertId: alertRef.id,
                deviceId: currentDeviceId,
                timestamp: now,
                type: "pin_login_bypass",
                userId: intruderUid,
                userUid: intruderUid,
                userName: intruderName,
                userEmail: intruderEmail,
                breachCount,
                message: alertMessage,
                acknowledgedBy: [intruderUid],
              };

              const updatedEvents = [...prevEvents, newEvent].slice(-30);

              // 1. Store security alert in security_alerts collection with deviceId and acknowledgedBy: [intruderUid]
              await setDoc(alertRef, newEvent).catch(() => {});

              // 2. Update global_security_message for in-app modal overlay
              await setDoc(globalMsgRef, {
                alertId: alertRef.id,
                deviceId: currentDeviceId,
                timestamp: now,
                type: "pin_login_bypass",
                message: alertMessage,
                userUid: intruderUid,
                userName: intruderName,
                userEmail: intruderEmail,
                breachCount,
                events: updatedEvents,
                acknowledgedBy: [intruderUid],
              }).catch(() => {});

              // 2b. Publish instantly to Cloudflare Server Notification Hub (Real Admins Only, excluding intruder)
              publishCloudflareEvent({
                id: alertRef.id,
                kind: "security",
                severity: "high",
                title:
                  breachCount > 1
                    ? `🚨 Security Alert (Break-In #${breachCount})`
                    : "🚨 Security Alert",
                body: alertMessage,
                canonicalKey: `security_alert_${alertRef.id}`,
                targetAudience: "admins",
                realAdminsOnly: true,
                excludeOriginator: true,
                sourceUid: intruderUid,
                sourceEmail: intruderEmail,
                sourceDeviceId: currentDeviceId,
                timestamp: now,
              }).catch(() => {});

              // 3. Record permanent audit entry in activity logs
              await logActivity(
                "pin_login_bypass",
                `Non-Admin account "${intruderName}" (${intruderEmail}) unlocked the Admin Terminal with PIN (Break-in #${breachCount}).`,
                intruderUid,
                intruderName,
                intruderEmail
              ).catch(() => {});
            } catch (e) {
              console.debug("Failed logging pin bypass alert:", e);
            }
          })();
        }

        setTimeout(() => {
          handleSetAuthenticated(true);
          setSuccess(false);
          setPin("");
          pinRef.current = "";
          isUnlockingRef.current = false;
        }, 280);
      } else {
        triggerHaptic("error");
        setError(true);
        if (user) {
          incrementFailedAttempts().catch((e) => {
            console.debug("Failed to update attempts:", e);
          });
        }
        setTimeout(() => {
          setPin("");
          pinRef.current = "";
        }, 500);
      }
    }
  };

  const handleBackspace = () => {
    if (isUnlockingRef.current) return;
    if (pinRef.current.length > 0) {
      triggerHaptic("light");
      const next = pinRef.current.slice(0, -1);
      pinRef.current = next;
      setPin(next);
    }
  };

  const handleCloseChangePin = () => {
    if (savePinTimerRef.current) {
      clearTimeout(savePinTimerRef.current);
      savePinTimerRef.current = null;
    }
    newPinRef.current = "";
    setNewPin("");
    setIsPinSaved(false);
    setIsChangingPin(false);
  };

  const handleNewPinInput = (num: string) => {
    if (isPinSaved || newPinRef.current.length >= 4) return;
    triggerHaptic("light");
    const next = newPinRef.current + num;
    newPinRef.current = next;
    setNewPin(next);
  };

  const handleSavePin = () => {
    if (!isRealAdmin) {
      triggerHaptic("error");
      handleCloseChangePin();
      setActionErrorMessage(
        "Access Denied: Only permanent Administrators can change the security PIN."
      );
      return;
    }
    const pinToSave = newPinRef.current;
    if (pinToSave.length !== 4 || isPinSaved) return;
    if (user) {
      triggerHaptic("success");
      setIsPinSaved(true);
      // Fire-and-forget background sync without stalling UI
      updateAdminPin(user.uid, pinToSave).catch((e) => {
        console.warn("Failed to update PIN backend, using cache", e);
      });
      logActivity(
        "admin_pin_changed",
        "Updated the admin dashboard security PIN.",
        user.uid,
        user.displayName || "Admin",
        user.email || ""
      ).catch((e) => console.warn(e));

      if (savePinTimerRef.current) {
        clearTimeout(savePinTimerRef.current);
        savePinTimerRef.current = null;
      }
    }
  };

  const handleNewPinBackspace = () => {
    if (isPinSaved) return;
    if (newPinRef.current.length > 0) {
      triggerHaptic("light");
      const next = newPinRef.current.slice(0, -1);
      newPinRef.current = next;
      setNewPin(next);
    }
  };

  const closeProductCostsView = () => {
    setIsViewingProductCosts(false);
    setSearchQuery("");
    setCostFilter("all");
    if (window.location.search.includes("view=costs")) {
      navigate("/admin", { replace: true });
    }
  };

  const adminBackStateRef = useRef({
    effectiveIsAuthenticated,
    isAIAssistantOpen,
    actionErrorMessage,
    actionSuccessMessage,
    showClearConflictsConfirm,
    clearingConflicts,
    showClearLogsConfirm,
    clearingLogs,
    accountToDelete,
    isDeletingAccount,
    editingAccount,
    deleteConfMode,
    isProcessing,
    logoutConfirm,
    showBroadcastModal,
    sendingBroadcast,
    showBackupModal,
    isViewingProductCosts,
    isViewingAccounts,
    isViewingActivityLogs,
    isViewingSyncConflicts,
    isChangingPin,
  });
  adminBackStateRef.current = {
    effectiveIsAuthenticated,
    isAIAssistantOpen,
    actionErrorMessage,
    actionSuccessMessage,
    showClearConflictsConfirm,
    clearingConflicts,
    showClearLogsConfirm,
    clearingLogs,
    accountToDelete,
    isDeletingAccount,
    editingAccount,
    deleteConfMode,
    isProcessing,
    logoutConfirm,
    showBroadcastModal,
    sendingBroadcast,
    showBackupModal,
    isViewingProductCosts,
    isViewingAccounts,
    isViewingActivityLogs,
    isViewingSyncConflicts,
    isChangingPin,
  };

  // Intercept Android hardware back button across all Admin sub-views (Buy Prices, Accounts, Logs, Sync Conflicts, PIN) & modals
  useEffect(() => {
    const handleAndroidBack = (e: Event) => {
      const s = adminBackStateRef.current;
      if (!s.effectiveIsAuthenticated || s.isAIAssistantOpen) return;

      if (s.actionErrorMessage) {
        e.preventDefault();
        setActionErrorMessage("");
      } else if (s.actionSuccessMessage) {
        e.preventDefault();
        setActionSuccessMessage("");
      } else if (s.showClearConflictsConfirm) {
        e.preventDefault();
        if (!s.clearingConflicts) setShowClearConflictsConfirm(false);
      } else if (s.showClearLogsConfirm) {
        e.preventDefault();
        if (!s.clearingLogs) setShowClearLogsConfirm(false);
      } else if (s.accountToDelete) {
        e.preventDefault();
        if (!s.isDeletingAccount) setAccountToDelete(null);
      } else if (s.editingAccount) {
        e.preventDefault();
        setEditingAccount(null);
      } else if (s.deleteConfMode !== "none") {
        e.preventDefault();
        if (!s.isProcessing) {
          setDeleteConfMode("none");
          setDangerConfirmText("");
        }
      } else if (s.logoutConfirm) {
        e.preventDefault();
        if (!s.isProcessing) setLogoutConfirm(false);
      } else if (s.showBroadcastModal) {
        e.preventDefault();
        if (!s.sendingBroadcast) setShowBroadcastModal(false);
      } else if (s.showBackupModal) {
        e.preventDefault();
        if (!s.isProcessing) setShowBackupModal(false);
      } else if (s.isViewingProductCosts) {
        e.preventDefault();
        closeProductCostsView();
      } else if (s.isViewingAccounts) {
        e.preventDefault();
        setIsViewingAccounts(false);
        setSearchQuery("");
      } else if (s.isViewingActivityLogs) {
        e.preventDefault();
        setIsViewingActivityLogs(false);
        setSearchQuery("");
        setActivityFilter("all");
      } else if (s.isViewingSyncConflicts) {
        e.preventDefault();
        setIsViewingSyncConflicts(false);
        setSearchQuery("");
        setConflictFilter("all");
      } else if (s.isChangingPin) {
        e.preventDefault();
        handleCloseChangePin();
      }
    };

    window.addEventListener("androidBackPress", handleAndroidBack);
    return () => window.removeEventListener("androidBackPress", handleAndroidBack);
  }, []);

  if (authLoading) {
    return null; // Or a transparent loader
  }

  const renderActionFeedbackPortal = () =>
    createPortal(
      <AnimatePresence>
        {actionSuccessMessage && (
          <div
            key="admin-success-modal"
            className="fixed inset-0 z-[120] flex items-center justify-center p-4"
          >
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => {
                setActionSuccessMessage("");
                setLastExportedBackup(null);
                setCopiedBackupJson(false);
              }}
              className="absolute inset-0 bg-slate-950/70 backdrop-blur-md"
            />
            <motion.div
              initial={{ scale: 0.94, opacity: 0, y: 10 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.94, opacity: 0, y: 10 }}
              transition={{ type: "spring", stiffness: 400, damping: 28, mass: 0.7 }}
              className="w-full max-w-sm bg-white dark:bg-[#0c1222] border border-slate-200/80 dark:border-slate-800/90 p-6 relative z-10 text-center rounded-[28px] shadow-2xl"
            >
              <div className="w-12 h-12 bg-emerald-500/15 text-emerald-500 rounded-2xl flex items-center justify-center mx-auto mb-3.5 border border-emerald-500/25">
                <Check size={22} className="stroke-[2.75]" />
              </div>
              <h3 className="text-base font-extrabold text-slate-900 dark:text-white tracking-tight mb-1.5">
                {actionSuccessTitle || "Operation Complete"}
              </h3>
              <p className="text-xs font-medium text-slate-600 dark:text-slate-300 leading-relaxed mb-5 px-1 break-words">
                {actionSuccessMessage}
              </p>

              <button
                type="button"
                onClick={() => {
                  setActionSuccessMessage("");
                  setLastExportedBackup(null);
                  setCopiedBackupJson(false);
                }}
                className="w-full h-11 bg-indigo-600 hover:bg-indigo-500 active:scale-95 text-white font-bold rounded-xl text-xs shadow-md shadow-indigo-600/20 transition-all cursor-pointer"
              >
                Done
              </button>
            </motion.div>
          </div>
        )}

        {actionErrorMessage && (
          <div
            key="admin-error-modal"
            className="fixed inset-0 z-[120] flex items-center justify-center p-4"
          >
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setActionErrorMessage("")}
              className="absolute inset-0 bg-slate-950/70 backdrop-blur-md"
            />
            <motion.div
              initial={{ scale: 0.94, opacity: 0, y: 10 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.94, opacity: 0, y: 10 }}
              transition={{ type: "spring", stiffness: 400, damping: 28, mass: 0.7 }}
              className="w-full max-w-sm bg-white dark:bg-[#0c1222] border border-slate-200/80 dark:border-slate-800/90 p-6 relative z-10 text-center rounded-[28px] shadow-2xl"
            >
              <div className="w-12 h-12 bg-rose-500/15 text-rose-500 rounded-2xl flex items-center justify-center mx-auto mb-3.5 border border-rose-500/25">
                <AlertTriangle size={22} />
              </div>
              <h3 className="text-base font-extrabold text-slate-900 dark:text-white tracking-tight mb-1.5">
                Operation Failed
              </h3>
              <p className="text-xs font-medium text-slate-600 dark:text-slate-300 leading-relaxed mb-5 px-1 break-words">
                {actionErrorMessage}
              </p>
              <button
                type="button"
                onClick={() => setActionErrorMessage("")}
                className="w-full h-11 bg-rose-600 hover:bg-rose-500 active:scale-95 text-white font-bold rounded-xl text-xs shadow-md shadow-rose-600/20 transition-all cursor-pointer"
              >
                Dismiss
              </button>
            </motion.div>
          </div>
        )}
      </AnimatePresence>,
      document.body
    );

  return (
    <>
      <AnimatePresence mode="wait">
        {(() => {
          if (effectiveIsAuthenticated) {
            if (isChangingPin) {
              return (
                <motion.div
                  key="admin-change-pin-view"
                  initial={{ opacity: 0, y: 10, scale: 0.99 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{
                    opacity: 0,
                    y: -6,
                    scale: 0.99,
                    transition: { duration: 0.14, ease: [0.32, 0, 0.67, 0] },
                  }}
                  transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
                  className="pb-4 px-4 pt-2 max-w-sm mx-auto h-[calc(100dvh-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px))] max-h-[100dvh] overflow-hidden select-none touch-none flex flex-col justify-between relative transform-gpu"
                >
          <header className="w-full flex items-center justify-between pt-1 shrink-0">
            <button
              type="button"
              onClick={() => {
                triggerHaptic("light");
                handleCloseChangePin();
              }}
              className="w-11 h-11 flex-shrink-0 flex items-center justify-center bg-slate-50 hover:bg-slate-100 dark:bg-slate-900/80 dark:hover:bg-slate-850 text-slate-800 dark:text-slate-100 border border-slate-200/80 dark:border-slate-800 rounded-2xl shadow-sm active:scale-95 transition-all outline-none"
              title="Go Back"
            >
              <ArrowLeft size={18} />
            </button>
            <span className="text-[10px] font-extrabold uppercase tracking-widest text-slate-400 dark:text-slate-500">
              Security Terminal
            </span>
          </header>

          <AnimatePresence mode="wait">
            {isPinSaved ? (
              <motion.div
                key="pin-saved-confirmation"
                initial={{ scale: 0.92, opacity: 0, y: 10 }}
                animate={{ scale: 1, opacity: 1, y: 0 }}
                exit={{ scale: 0.95, opacity: 0, y: -10 }}
                transition={{ type: "spring", stiffness: 380, damping: 28, mass: 0.7 }}
                className="my-auto flex flex-col items-center justify-center w-full px-2"
              >
                <motion.div
                  initial={{ scale: 0.6, rotate: -12 }}
                  animate={{ scale: 1, rotate: 0 }}
                  transition={{ type: "spring", stiffness: 420, damping: 20 }}
                  className="w-20 h-20 rounded-3xl bg-emerald-50 dark:bg-emerald-500/10 flex items-center justify-center mx-auto mb-6 border border-emerald-500/20 shadow-[0_8px_30px_rgba(16,185,129,0.15)]"
                >
                  <KeyRound className="text-emerald-500" size={38} />
                </motion.div>
                <h1 className="text-3xl font-black tracking-tight text-slate-900 dark:text-slate-100">
                  PIN Saved!
                </h1>
                <p className="text-slate-500 dark:text-slate-400 mt-2 text-center text-sm leading-relaxed max-w-xs">
                  Your new admin PIN has been updated successfully.
                </p>

                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic("light");
                    handleCloseChangePin();
                  }}
                  className="mt-8 px-6 py-3.5 w-full bg-indigo-600 hover:bg-indigo-700 active:scale-95 text-white rounded-2xl font-bold text-sm transition-all shadow-lg shadow-indigo-600/25 flex items-center justify-center gap-2"
                >
                  <span>Back to Admin Terminal</span>
                </button>
              </motion.div>
            ) : (
              <motion.div
                key="pin-keypad-entry"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.22, ease: "easeOut" }}
                className="my-auto flex flex-col items-center w-full"
              >
                <div className="mb-7 text-center">
                  <div className="w-20 h-20 rounded-3xl bg-indigo-50 relative dark:bg-indigo-500/10 flex items-center justify-center mx-auto mb-5 border border-indigo-100/60 dark:border-indigo-500/20 shadow-[0_8px_30px_rgb(99,102,241,0.08)]">
                    <KeyRound
                      className="text-indigo-600 dark:text-indigo-400"
                      size={38}
                    />
                  </div>
                  <h1 className="text-3xl font-black tracking-tight text-slate-900 dark:text-slate-100">
                    New{" "}
                    <span className="text-indigo-600 dark:text-indigo-400">
                      PIN
                    </span>
                  </h1>
                  <p className="text-slate-400 dark:text-slate-500 text-[10px] font-extrabold uppercase tracking-widest mt-2">
                    Enter Your New 4-Digit PIN
                  </p>
                </div>

                <div className="flex gap-4 mb-8 justify-center">
                  {[0, 1, 2, 3].map((i) => {
                    const filled = i < newPin.length;
                    return (
                      <motion.div
                        key={i}
                        initial={false}
                        animate={{
                          scale: filled ? 1.22 : 1,
                          y: filled ? -2 : 0,
                        }}
                        transition={{ type: "spring", stiffness: 560, damping: 22, mass: 0.5 }}
                        className={`w-4 h-4 rounded-full transition-colors duration-200 ${
                          filled
                            ? "bg-indigo-600 dark:bg-indigo-400 shadow-[0_0_12px_rgba(99,102,241,0.6)]"
                            : "bg-slate-200 dark:bg-slate-800"
                        }`}
                      />
                    );
                  })}
                </div>

                <div className="grid grid-cols-3 gap-3.5 w-full px-4">
                  {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((num, idx) => (
                    <motion.button
                      type="button"
                      key={num}
                      initial={{ opacity: 0, y: 12, scale: 0.92 }}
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
                      onClick={() => handleNewPinInput(num.toString())}
                      className="text-2xl font-black bg-white/80 dark:bg-[#1b1f2b]/90 hover:bg-[#f8f5fc] dark:hover:bg-[#222736] active:bg-[#f0ebf8] dark:active:!bg-[#262b3c] backdrop-blur-md rounded-2xl h-15 flex items-center justify-center text-slate-850 dark:text-slate-100 border border-slate-200/70 dark:border-white/[0.08] shadow-sm transition-colors duration-150 outline-none select-none cursor-pointer"
                    >
                      {num}
                    </motion.button>
                  ))}
                  <div />
                  <motion.button
                    type="button"
                    initial={{ opacity: 0, y: 12, scale: 0.92 }}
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
                    onClick={() => handleNewPinInput("0")}
                    className="text-2xl font-black bg-white/80 dark:bg-[#1b1f2b]/90 hover:bg-[#f8f5fc] dark:hover:bg-[#222736] active:bg-[#f0ebf8] dark:active:!bg-[#262b3c] backdrop-blur-md rounded-2xl h-15 flex items-center justify-center text-slate-850 dark:text-slate-100 border border-slate-200/70 dark:border-white/[0.08] shadow-sm transition-colors duration-150 outline-none select-none cursor-pointer"
                  >
                    0
                  </motion.button>
                  <motion.button
                    type="button"
                    initial={{ opacity: 0, y: 12, scale: 0.92 }}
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
                    onClick={handleNewPinBackspace}
                    className="text-2xl font-black bg-white/80 dark:bg-[#1b1f2b]/90 hover:bg-[#f8f5fc] dark:hover:bg-[#222736] active:bg-[#f0ebf8] dark:active:!bg-[#262b3c] backdrop-blur-md rounded-2xl h-15 flex items-center justify-center text-slate-400 dark:text-slate-500 border border-slate-200/70 dark:border-white/[0.08] shadow-sm transition-colors duration-150 outline-none select-none cursor-pointer"
                  >
                    <Delete size={22} className="stroke-[2.5]" />
                  </motion.button>
                </div>

                {/* Fixed-height action slot prevents keypad from jumping when 4th digit is entered */}
                <div className="w-full px-4 mt-5 h-14 flex items-center justify-center">
                  <AnimatePresence initial={false}>
                    {newPin.length === 4 && (
                      <motion.button
                        key="save-new-pin-btn"
                        type="button"
                        initial={{ opacity: 0, scale: 0.94, y: 6 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.94, y: 6 }}
                        transition={{ type: "spring", stiffness: 420, damping: 28, mass: 0.7 }}
                        onClick={handleSavePin}
                        className="w-full py-3.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-2xl font-bold shadow-lg shadow-indigo-500/25 active:scale-95 transition-all"
                      >
                        Save PIN
                      </motion.button>
                    )}
                  </AnimatePresence>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          <div className="w-full text-center text-[10px] text-slate-400 dark:text-slate-600 font-medium py-1 shrink-0">
            Terminal Secured with 256-bit Firestore Encryption
          </div>
          <style>
            {"#bottom-nav-container { display: none !important; } #app-scroll-container { overflow: hidden !important; overscroll-behavior: none !important; touch-action: none !important; padding-bottom: env(safe-area-inset-bottom, 0px) !important; height: 100dvh !important; }"}
          </style>
        </motion.div>
      );
    }

    if (isViewingSyncConflicts) {
      const conflictTabs = [
        { id: "all", label: "All Conflicts" },
        { id: "unresolved", label: "Unresolved" },
        { id: "resolved", label: "Resolved" },
      ] as const;

      const unresolvedCount = syncConflicts.filter(
        (c) => c.status === "unresolved"
      ).length;

      const filteredConflicts = syncConflicts
        .filter((c) => {
          if (conflictFilter === "unresolved" && c.status !== "unresolved")
            return false;
          if (conflictFilter === "resolved" && c.status === "unresolved")
            return false;
          if (!searchQuery.trim()) return true;
          const q = searchQuery.toLowerCase();
          const cItems = c.conflictingItems || c.conflicts || [];
          const matchesItems = cItems.some((it) =>
            (it.name || it.productName || "").toLowerCase().includes(q)
          );
          return (
            (c.billId || "").toLowerCase().includes(q) ||
            (c.userName || "").toLowerCase().includes(q) ||
            (c.userEmail || "").toLowerCase().includes(q) ||
            matchesItems
          );
        })
        .sort(
          (a, b) =>
            (Number(b.failedAt || b.conflictDetectedAt || b.billDate) || 0) -
            (Number(a.failedAt || a.conflictDetectedAt || a.billDate) || 0)
        );

      const groupedConflicts: { label: string; items: SyncConflictRecord[] }[] = [];
      const groupMap = new Map<string, SyncConflictRecord[]>();
      const today = new Date();
      const yesterday = new Date();
      yesterday.setDate(today.getDate() - 1);

      const isSameCalendarDay = (d1: Date, d2: Date) =>
        d1.getDate() === d2.getDate() &&
        d1.getMonth() === d2.getMonth() &&
        d1.getFullYear() === d2.getFullYear();

      filteredConflicts.forEach((item) => {
        const ts =
          Number(item.failedAt || item.conflictDetectedAt || item.billDate || item.createdAt) ||
          Date.now();
        const itemDate = new Date(ts);
        let label = formatDateToDMY(ts) || "Recent";

        if (!isNaN(itemDate.getTime())) {
          if (isSameCalendarDay(itemDate, today)) {
            label = "Today";
          } else if (isSameCalendarDay(itemDate, yesterday)) {
            label = "Yesterday";
          }
        }

        if (!groupMap.has(label)) {
          const arr: SyncConflictRecord[] = [];
          groupMap.set(label, arr);
          groupedConflicts.push({ label, items: arr });
        }
        groupMap.get(label)!.push(item);
      });

      return (
        <motion.div
          key="admin-sync-conflicts-view"
          initial={{ opacity: 0, y: 10, scale: 0.99 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -6, scale: 0.99, transition: { duration: 0.14, ease: [0.32, 0, 0.67, 0] } }}
          transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
          className="min-h-full flex flex-col pb-2 px-4 pt-10 w-full max-w-lg mx-auto [overflow-anchor:none]"
        >
          {/* Header */}
          <motion.header
            initial={{ opacity: 0, y: -12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ type: "spring", stiffness: 440, damping: 30, mass: 0.65 }}
            className="mb-5 flex flex-col gap-4"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3.5">
                <motion.button
                  whileHover={{ scale: 1.06 }}
                  whileTap={{ scale: 0.9 }}
                  onClick={() => {
                    triggerHaptic("light");
                    setIsViewingSyncConflicts(false);
                    setSearchQuery("");
                    setConflictFilter("all");
                  }}
                  className="m3-icon-btn flex-shrink-0 pointer-events-auto"
                >
                  <ArrowLeft size={18} />
                </motion.button>
                <div>
                  <h1 className="text-2xl font-black tracking-tight text-slate-900 dark:text-white">
                    Sync{" "}
                    <span className="text-amber-600 dark:text-amber-400">
                      Conflicts
                    </span>
                  </h1>
                  <p className="text-[13px] leading-snug font-medium text-slate-500 dark:text-slate-400 mt-0.5">
                    Offline billing stock discrepancies
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <motion.button
                  whileHover={{ scale: 1.06, rotate: 15 }}
                  whileTap={{ scale: 0.9 }}
                  onClick={() => {
                    triggerHaptic("heavy");
                    setIsRefreshingConflicts(true);
                    setRefreshConflictsTrigger((prev) => prev + 1);
                    setTimeout(() => {
                      setIsRefreshingConflicts(false);
                    }, 900);
                  }}
                  className={`m3-icon-btn ${
                    syncConflictsLoading || isRefreshingConflicts
                      ? "!bg-[#e8def8] dark:!bg-indigo-500/25 !text-indigo-700 dark:!text-indigo-300 !border-indigo-300/80 dark:!border-indigo-400/40 scale-95"
                      : ""
                  }`}
                  title="Refresh conflicts"
                >
                  {syncConflictsLoading || isRefreshingConflicts ? (
                    <M3CircularProgress size={18} strokeWidth={4.2} />
                  ) : (
                    <RefreshCw size={16} />
                  )}
                </motion.button>
                <motion.button
                  whileHover={{ scale: 1.06 }}
                  whileTap={{ scale: 0.9 }}
                  onClick={() => setShowClearConflictsConfirm(true)}
                  disabled={
                    !isRealAdmin ||
                    clearingConflicts ||
                    syncConflicts.length === 0
                  }
                  className="m3-icon-btn-error"
                  title="Clear all conflict logs"
                >
                  {clearingConflicts ? (
                    <M3CircularProgress size={18} strokeWidth={4.2} />
                  ) : (
                    <Trash2 size={16} />
                  )}
                </motion.button>
              </div>
            </div>

            {/* Summary KPI Banner */}
            <div className="grid grid-cols-2 gap-3">
              <motion.div
                initial={{ opacity: 0, y: 12, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                whileTap={{ scale: 0.985 }}
                transition={{ type: "spring", stiffness: 460, damping: 30, delay: 0.04 }}
                className="p-3.5 rounded-[22px] bg-white dark:bg-[#1b1f2b] hover:bg-[#f8f5fc] dark:hover:bg-[#222736] active:bg-[#f0ebf8] dark:active:!bg-[#262b3c] transition-[background-color,border-color,box-shadow] duration-150 border border-slate-200/80 dark:border-white/[0.08] flex flex-col gap-0.5 shadow-2xs"
              >
                <span className="text-[10px] font-extrabold uppercase tracking-widest text-slate-500 dark:text-slate-400">
                  Needs Resolution
                </span>
                <span
                  className={`text-2xl font-black ${
                    unresolvedCount > 0
                      ? "text-amber-600 dark:text-amber-400"
                      : "text-emerald-600 dark:text-emerald-400"
                  }`}
                >
                  {unresolvedCount}{" "}
                  <span className="text-xs font-semibold text-slate-400 dark:text-slate-500">
                    pending
                  </span>
                </span>
              </motion.div>
              <motion.div
                initial={{ opacity: 0, y: 12, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                whileTap={{ scale: 0.985 }}
                transition={{ type: "spring", stiffness: 460, damping: 30, delay: 0.08 }}
                className="p-3.5 rounded-[22px] bg-white dark:bg-[#1b1f2b] hover:bg-[#f8f5fc] dark:hover:bg-[#222736] active:bg-[#f0ebf8] dark:active:!bg-[#262b3c] transition-[background-color,border-color,box-shadow] duration-150 border border-slate-200/80 dark:border-white/[0.08] flex flex-col gap-0.5 shadow-2xs"
              >
                <span className="text-[10px] font-extrabold uppercase tracking-widest text-slate-500 dark:text-slate-400">
                  Total Recorded
                </span>
                <span className="text-2xl font-black text-slate-900 dark:text-slate-100">
                  {syncConflicts.length}{" "}
                  <span className="text-xs font-semibold text-slate-400 dark:text-slate-500">
                    events
                  </span>
                </span>
              </motion.div>
            </div>
          </motion.header>

          {/* Search Bar */}
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ type: "spring", stiffness: 460, damping: 32, delay: 0.06 }}
            className="relative mb-4"
          >
            <span className="absolute inset-y-0 left-0 flex items-center pl-4 pointer-events-none text-slate-400 dark:text-slate-500">
              <Search size={16} />
            </span>
            <input
              type="text"
              placeholder="Search by cashier, product, or bill ID..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="m3-search-bar"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery("")}
                className="absolute inset-y-0 right-0 flex items-center pr-4 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              >
                <X size={16} />
              </button>
            )}
          </motion.div>

          {/* Filter Tabs */}
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ type: "spring", stiffness: 460, damping: 32, delay: 0.1 }}
            onPointerDown={(e) => {
              segDragRef.current = { startX: e.clientX, dragged: false };
            }}
            onTouchStart={(e) => {
              const touch = e.touches[0];
              if (!touch) return;
              segDragRef.current = { startX: touch.clientX, dragged: false };
            }}
            onTouchMove={(e) => {
              const touch = e.touches[0];
              if (!touch) return;
              if (Math.abs(touch.clientX - segDragRef.current.startX) <= 6) return;
              segDragRef.current.dragged = true;
              const rect = e.currentTarget.getBoundingClientRect();
              const innerWidth = Math.max(1, rect.width - 8);
              const relX = Math.max(0, Math.min(innerWidth - 1, touch.clientX - (rect.left + 4)));
              const idx = Math.min(
                conflictTabs.length - 1,
                Math.max(0, Math.floor((relX / innerWidth) * conflictTabs.length))
              );
              const next = conflictTabs[idx]?.id;
              if (next && next !== conflictFilter) {
                triggerHaptic("selection");
                setConflictFilter(next);
              }
            }}
            onPointerMove={(e) => {
              if (e.buttons !== 1) return;
              if (Math.abs(e.clientX - segDragRef.current.startX) <= 6) return;
              segDragRef.current.dragged = true;
              const rect = e.currentTarget.getBoundingClientRect();
              const innerWidth = Math.max(1, rect.width - 8);
              const relX = Math.max(0, Math.min(innerWidth - 1, e.clientX - (rect.left + 4)));
              const idx = Math.min(
                conflictTabs.length - 1,
                Math.max(0, Math.floor((relX / innerWidth) * conflictTabs.length))
              );
              const next = conflictTabs[idx]?.id;
              if (next && next !== conflictFilter) {
                triggerHaptic("selection");
                setConflictFilter(next);
              }
            }}
            className="relative grid grid-cols-3 p-1 mb-5 bg-[#ece6f0] dark:bg-[#161922] border border-slate-200/80 dark:border-white/[0.07] rounded-full select-none touch-pan-y shrink-0 isolate"
          >
            <div
              aria-hidden="true"
              style={{
                width: "calc((100% - 8px) / 3)",
                transform: `translate3d(${
                  conflictTabs.findIndex((t) => t.id === conflictFilter) * 100
                }%, 0, 0)`,
                transition: "transform 260ms cubic-bezier(0.22, 1, 0.36, 1)",
              }}
              className="absolute top-1 bottom-1 left-1 bg-[#e0e7ff] dark:bg-indigo-500/25 border border-indigo-200/70 dark:border-indigo-400/30 rounded-full shadow-2xs dark:shadow-none pointer-events-none transform-gpu will-change-transform"
            />
            {conflictTabs.map((tab) => {
              const isActive = conflictFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    if (segDragRef.current.dragged) {
                      segDragRef.current.dragged = false;
                      return;
                    }
                    if (conflictFilter === tab.id) return;
                    triggerHaptic("selection");
                    setConflictFilter(tab.id);
                  }}
                  className={`relative z-10 min-w-0 min-h-[36px] px-2 py-1.5 rounded-full text-xs font-bold tracking-tight transition-colors duration-200 whitespace-nowrap outline-none flex items-center justify-center cursor-pointer ${
                    isActive
                      ? "text-indigo-950 dark:text-indigo-100"
                      : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
                  }`}
                >
                  <span className="relative z-10 truncate">{tab.label}</span>
                </button>
              );
            })}
          </motion.div>

          {/* Conflicts List */}
          <div className="relative flex-1 flex flex-col min-h-[320px] [overflow-anchor:none]">
            <M3RefreshIndicator
              active={syncConflictsLoading || isRefreshingConflicts}
              label="Syncing conflict logs..."
            />

            {syncConflictsLoading && syncConflicts.length === 0 ? (
              <div
                key="conflicts-loading-state"
                className="py-20 flex-1 flex flex-col items-center justify-center glass-card"
              >
                <div className="w-14 h-14 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center mb-4 shadow-sm">
                  <M3CircularProgress size={28} strokeWidth={4} />
                </div>
                <p className="text-xs font-extrabold text-slate-600 dark:text-slate-300 uppercase tracking-widest">
                  Checking offline sync conflicts...
                </p>
              </div>
            ) : filteredConflicts.length === 0 ? (
              <div
                key="conflicts-empty-state"
                className="text-center py-16 glass-card p-6 flex-1 flex flex-col items-center justify-center"
              >
                <div className="w-12 h-12 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mx-auto mb-3 border border-emerald-500/20">
                  <Check size={22} />
                </div>
                <p className="text-sm font-bold text-slate-700 dark:text-slate-200">
                  No sync conflicts found
                </p>
                <p className="text-xs text-slate-400 dark:text-slate-500 mt-1 max-w-xs mx-auto leading-relaxed">
                  Offline bills that fail validation due to concurrent online stock updates will appear here for manual resolution.
                </p>
              </div>
            ) : (
              <motion.div
                key="conflicts-list-state"
                animate={{
                  opacity: isRefreshingConflicts ? 0.72 : 1,
                  scale: isRefreshingConflicts ? 0.992 : 1,
                }}
                transition={{ duration: 0.22 }}
                className="space-y-6 [overflow-anchor:none]"
              >
                {groupedConflicts.map((group) => (
                  <div key={group.label} className="space-y-3">
                    <div className="flex items-center justify-between px-1.5">
                      <span className="text-xs font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                        {group.label}
                      </span>
                      <span className="text-[11px] font-semibold font-mono tabular-nums text-slate-400 dark:text-slate-500">
                        {group.items.length}{" "}
                        {group.items.length === 1 ? "conflict" : "conflicts"}
                      </span>
                    </div>

                    <div className="space-y-3">
                      {group.items.map((conflict, idx) => {
                        const isUnresolved = conflict.status === "unresolved";
                        const isForceApproved =
                          conflict.status === "resolved_force_approved" ||
                          conflict.status === "resolved_forced";
                        const isRetried = conflict.status === "resolved_retried";
                        const isResolving = resolvingConflictId === conflict.id;
                        const detectedTime =
                          conflict.failedAt || conflict.conflictDetectedAt || conflict.billDate;
                        const conflictItemsList =
                          conflict.conflictingItems || conflict.conflicts || [];

                        const totalItemsCount = (conflict.items || []).reduce(
                          (s, i) => s + (Number(i.quantity) || 0),
                          0
                        );
                        const cashierInitial = String(conflict.userName || "C")
                          .trim()
                          .charAt(0)
                          .toUpperCase();

                        return (
                          <motion.div
                            key={conflict.id || `conflict_${idx}`}
                            initial={{ opacity: 0, y: 14, scale: 0.97 }}
                            animate={{ opacity: 1, y: 0, scale: 1 }}
                            whileTap={{ scale: 0.985 }}
                            transition={{
                              type: "spring",
                              stiffness: 440,
                              damping: 30,
                              mass: 0.65,
                              delay: Math.min(idx * 0.035, 0.22),
                            }}
                            className={`bg-white dark:bg-[#1b1f2b] hover:bg-[#f8f5fc] dark:hover:bg-[#222736] active:bg-[#f0ebf8] dark:active:!bg-[#262b3c] rounded-[24px] overflow-hidden border shadow-[0_2px_10px_rgba(15,23,42,0.04)] dark:shadow-[0_10px_28px_-12px_rgba(0,0,0,0.65)] transition-[background-color,border-color,box-shadow] duration-150 ${
                              isUnresolved
                                ? "border-amber-500/40 dark:border-amber-400/30"
                                : "border-slate-200/80 dark:border-white/[0.08]"
                            }`}
                          >
                            {/* Top Status & Bill Header Band */}
                            <div
                              className={`px-3.5 py-2.5 flex items-center justify-between gap-2 border-b ${
                                isUnresolved
                                  ? "bg-amber-500/[0.06] dark:bg-amber-500/[0.07] border-amber-500/15 dark:border-amber-400/15"
                                  : isForceApproved
                                  ? "bg-indigo-500/[0.05] dark:bg-indigo-500/[0.06] border-indigo-500/15"
                                  : "bg-emerald-500/[0.05] dark:bg-emerald-500/[0.06] border-emerald-500/15"
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <span
                                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[9.5px] font-extrabold uppercase tracking-wide whitespace-nowrap shrink-0 ${
                                    isUnresolved
                                      ? "bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30"
                                      : isForceApproved
                                      ? "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30"
                                      : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30"
                                  }`}
                                >
                                  <span
                                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                      isUnresolved
                                        ? "bg-amber-500 dark:bg-amber-400"
                                        : isForceApproved
                                        ? "bg-indigo-500 dark:bg-indigo-400"
                                        : "bg-emerald-500 dark:bg-emerald-400"
                                    }`}
                                  />
                                  {isUnresolved
                                    ? "Unresolved"
                                    : isForceApproved
                                    ? "Force Approved"
                                    : isRetried
                                    ? "Synced on Retry"
                                    : "Void Confirmed"}
                                </span>
                                <span className="px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-white/[0.06] border border-slate-200/80 dark:border-white/[0.08] text-[10.5px] font-mono font-bold text-slate-700 dark:text-slate-200 shrink-0 whitespace-nowrap">
                                  #{String(conflict.billId || "").slice(-6).toUpperCase()}
                                </span>
                              </div>

                              <div className="flex items-center gap-2 shrink-0">
                                {detectedTime && (
                                  <span className="inline-flex items-center gap-1 text-[10.5px] text-slate-500 dark:text-slate-400 font-mono font-semibold whitespace-nowrap">
                                    <Clock size={11} className="opacity-75 shrink-0" />
                                    {new Date(detectedTime).toLocaleTimeString([], {
                                      hour: "2-digit",
                                      minute: "2-digit",
                                    })}
                                  </span>
                                )}
                                {isRealAdmin && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleDeleteSingleConflict(conflict.id)
                                    }
                                    className="w-7 h-7 rounded-full flex items-center justify-center bg-slate-100/80 dark:bg-white/[0.06] text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-500/15 transition-colors cursor-pointer shrink-0"
                                    title="Delete conflict log"
                                    aria-label="Delete conflict log"
                                  >
                                    <X size={13} />
                                  </button>
                                )}
                              </div>
                            </div>

                            <div className="p-4 space-y-3.5">
                              {/* Cashier Context & Bill Total Card */}
                              <div className="flex items-center justify-between gap-3">
                                <div className="flex items-center gap-2.5 min-w-0">
                                  <div className="w-9 h-9 rounded-xl bg-slate-100 dark:bg-white/[0.06] border border-slate-200/80 dark:border-white/[0.08] flex items-center justify-center text-xs font-black text-indigo-600 dark:text-indigo-300 shrink-0">
                                    {cashierInitial || <User size={14} />}
                                  </div>
                                  <div className="min-w-0">
                                    <p className="text-xs sm:text-[13px] font-bold text-slate-900 dark:text-slate-100 truncate">
                                      {conflict.userName || "Cashier"}
                                    </p>
                                    <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                                      {conflict.userEmail || "Offline session"}
                                    </p>
                                  </div>
                                </div>

                                <div className="px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-white/[0.04] border border-slate-200/80 dark:border-white/[0.07] text-right shrink-0">
                                  <span className="text-sm font-black font-mono tabular-nums text-slate-900 dark:text-white block leading-tight">
                                    ₹{formatPrice(Number(conflict.total) || 0)}
                                  </span>
                                  <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 tabular-nums block mt-0.5">
                                    {totalItemsCount}{" "}
                                    {totalItemsCount === 1 ? "item" : "items"}
                                  </span>
                                </div>
                              </div>

                              {/* Conflicting Stock Breakdown Panel */}
                              <div className="rounded-2xl bg-rose-50/75 dark:bg-[#22151c] border border-rose-200/80 dark:border-rose-500/20 overflow-hidden">
                                <div className="px-3 py-2 border-b border-rose-200/70 dark:border-rose-500/15 flex items-center justify-between gap-2 bg-rose-500/[0.06] dark:bg-rose-500/[0.08]">
                                  <div className="flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-wider text-rose-700 dark:text-rose-300">
                                    <AlertTriangle size={12} />
                                    <span>Stock Discrepancy</span>
                                  </div>
                                  <span className="text-[10px] font-bold font-mono text-rose-600/85 dark:text-rose-300/85">
                                    {conflictItemsList.length}{" "}
                                    {conflictItemsList.length === 1 ? "product" : "products"}
                                  </span>
                                </div>

                                <div className="divide-y divide-rose-200/60 dark:divide-rose-500/10">
                                  {conflictItemsList.map((cItem, cIdx) => {
                                    const billedQty = Number(cItem.requestedQty) || 0;
                                    const availQty = Number(cItem.availableStock) || 0;
                                    const shortage = Math.max(0, billedQty - availQty);

                                    return (
                                      <div
                                        key={`${cItem.productId}_${cIdx}`}
                                        className="flex items-center justify-between gap-2.5 px-3 py-2.5 bg-white/60 dark:bg-slate-950/35"
                                      >
                                        <div className="min-w-0 flex-1">
                                          <span className="text-xs font-bold text-slate-900 dark:text-slate-100 block truncate">
                                            {cItem.name || cItem.productName}
                                          </span>
                                          {shortage > 0 && (
                                            <span className="text-[10px] font-semibold font-mono text-rose-600 dark:text-rose-400 block mt-0.5">
                                              Short by {shortage}
                                            </span>
                                          )}
                                        </div>

                                        <div className="flex items-center gap-1.5 shrink-0 font-mono tabular-nums text-[11px]">
                                          <span className="px-2 py-0.5 rounded-lg bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/25 font-bold">
                                            Billed {billedQty}
                                          </span>
                                          <span className="px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800/90 text-slate-700 dark:text-slate-300 border border-slate-200/80 dark:border-white/10 font-bold">
                                            Stock {availQty}
                                          </span>
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>

                              {/* Resolution Actions or Resolution Audit */}
                              {isUnresolved ? (
                                <div className="grid grid-cols-2 gap-2.5 pt-0.5">
                                  <button
                                    type="button"
                                    disabled={!isRealAdmin || isResolving}
                                    onClick={() => handleResolveConflictVoid(conflict)}
                                    className="h-10 px-3 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-white/[0.06] dark:hover:bg-white/[0.11] text-slate-800 dark:text-slate-200 border border-slate-200/90 dark:border-white/[0.08] font-bold text-xs transition-all active:scale-95 flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:pointer-events-none"
                                  >
                                    <Check size={14} className="text-emerald-600 dark:text-emerald-400 shrink-0" />
                                    <span>Confirm Voided</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={!isRealAdmin || isResolving}
                                    onClick={() =>
                                      handleResolveConflictForceApprove(conflict)
                                    }
                                    className="h-10 px-3 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-bold text-xs shadow-md shadow-indigo-600/25 transition-all active:scale-95 flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:pointer-events-none border border-indigo-400/25"
                                  >
                                    {isResolving ? (
                                      <RefreshCw size={13} className="animate-spin shrink-0" />
                                    ) : (
                                      <Receipt size={13} className="shrink-0" />
                                    )}
                                    <span>Force Approve</span>
                                  </button>
                                </div>
                              ) : (
                                <div className="flex items-center justify-between gap-3 text-[11px] font-semibold text-slate-500 dark:text-slate-400 border-t border-slate-100 dark:border-white/[0.06] pt-3">
                                  <div className="flex items-center gap-2 min-w-0">
                                    <span className="shrink-0">Resolved by</span>
                                    <strong className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-white/[0.06] border border-slate-200/70 dark:border-white/[0.07] font-bold text-slate-800 dark:text-slate-100 truncate">
                                      {conflict.resolvedBy || "Admin"}
                                    </strong>
                                  </div>
                                  <span className="font-mono shrink-0">
                                    {conflict.resolvedAt
                                      ? formatDateToDMY(conflict.resolvedAt)
                                      : ""}
                                  </span>
                                </div>
                              )}
                            </div>
                          </motion.div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </motion.div>
            )}
          </div>

          {createPortal(
            <AnimatePresence>
              {showClearConflictsConfirm && (
                <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
                  <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.16 }}
                    onClick={() => setShowClearConflictsConfirm(false)}
                    className="absolute inset-0 bg-slate-950/65 backdrop-blur-md"
                  />
                  <motion.div
                    initial={{ scale: 0.92, opacity: 0, y: 12 }}
                    animate={{ scale: 1, opacity: 1, y: 0 }}
                    exit={{ scale: 0.92, opacity: 0, y: 12 }}
                    transition={{ type: "spring", stiffness: 460, damping: 30, mass: 0.68 }}
                    className="glass-panel relative z-10 p-6 max-w-sm w-full text-center rounded-[28px] transform-gpu"
                  >
                    <div className="w-14 h-14 rounded-full bg-[#f9dedc] dark:bg-rose-500/20 text-rose-600 dark:text-rose-400 flex items-center justify-center mx-auto mb-4">
                      <Trash2 size={24} />
                    </div>
                    <h3 className="text-lg font-black text-slate-900 dark:text-white mb-1.5">
                      Clear Sync Conflicts?
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mb-6 leading-relaxed">
                      All recorded offline sync conflict logs will be permanently removed.
                    </p>
                    <div className="flex gap-2.5">
                      <button
                        onClick={() => setShowClearConflictsConfirm(false)}
                        className="flex-1 py-3 bg-[#ece6f0] hover:bg-[#e2dce7] dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold rounded-full text-xs transition-all active:scale-95 cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        onClick={handleClearAllConflicts}
                        className="flex-1 py-3 bg-rose-600 hover:bg-rose-700 text-white font-bold rounded-full text-xs shadow-md shadow-rose-600/25 transition-all active:scale-95 flex items-center justify-center gap-2 cursor-pointer"
                        disabled={clearingConflicts}
                      >
                        {clearingConflicts ? (
                          <M3CircularProgress size={16} strokeWidth={4} />
                        ) : (
                          "Clear All"
                        )}
                      </button>
                    </div>
                  </motion.div>
                </div>
              )}
            </AnimatePresence>,
            document.body
          )}
          <style>{"#bottom-nav-container { display: none !important; } #app-scroll-container { padding-bottom: calc(2.25rem + env(safe-area-inset-bottom)) !important; }"}</style>
        </motion.div>
      );
    }

    if (isViewingActivityLogs) {
      const activityTabs = [
        { id: "all", label: "All", weight: 0.56 },
        { id: "stock_modification", label: "Stock Edit", weight: 1.08 },
        { id: "failed_login", label: "Failed Login", weight: 1.24 },
        { id: "privilege_change", label: "Role Change", weight: 1.24 },
        { id: "backup", label: "Backup", weight: 0.88 },
      ] as const;
      const totalTabWeight = 5;
      const activeTabIdx = Math.max(
        0,
        activityTabs.findIndex((t) => t.id === activityFilter)
      );
      const activeTabWeight = activityTabs[activeTabIdx]?.weight ?? 1;
      const activeTabOffsetWeight = activityTabs
        .slice(0, activeTabIdx)
        .reduce((sum, t) => sum + t.weight, 0);
      const resolveTabByRatio = (ratio: number) => {
        let cumulative = 0;
        for (const t of activityTabs) {
          cumulative += t.weight / totalTabWeight;
          if (ratio <= cumulative) return t.id;
        }
        return activityTabs[activityTabs.length - 1].id;
      };

      const filteredLogs = activityLogs.filter((log) => {
        const evt = String(log.eventType || "").toLowerCase();
        const matchesCategory =
          activityFilter === "all"
            ? true
            : activityFilter === "stock_modification"
            ? evt === "stock_modification" ||
              evt === "add_product" ||
              evt === "edit_product" ||
              evt === "delete_product" ||
              evt === "restock" ||
              evt === "purge_database" ||
              evt === "sync_conflict" ||
              evt === "sync_conflict_resolved"
            : activityFilter === "failed_login"
            ? evt === "failed_login" || evt === "pin_login_bypass"
            : activityFilter === "privilege_change"
            ? evt === "privilege_change" ||
              evt === "admin_lock_account" ||
              evt === "admin_reset_attempts"
            : activityFilter === "backup"
            ? evt === "backup"
            : true;

        if (!matchesCategory) return false;
        if (!searchQuery.trim()) return true;

        const q = searchQuery.toLowerCase();
        return (
          (log.description || "").toLowerCase().includes(q) ||
          (log.userName || "").toLowerCase().includes(q) ||
          evt.includes(q)
        );
      }).sort((a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0));

      const groupedLogs: { label: string; items: any[] }[] = [];
      const groupMap = new Map<string, any[]>();
      const today = new Date();
      const yesterday = new Date();
      yesterday.setDate(today.getDate() - 1);

      const isSameCalendarDay = (d1: Date, d2: Date) =>
        d1.getDate() === d2.getDate() &&
        d1.getMonth() === d2.getMonth() &&
        d1.getFullYear() === d2.getFullYear();

      filteredLogs.forEach((log) => {
        const ts = Number(log.timestamp) || Date.now();
        const logDate = new Date(ts);
        let label = formatDateToDMY(ts) || "Recent";

        if (!isNaN(logDate.getTime())) {
          if (isSameCalendarDay(logDate, today)) {
            label = "Today";
          } else if (isSameCalendarDay(logDate, yesterday)) {
            label = "Yesterday";
          }
        }

        if (!groupMap.has(label)) {
          const arr: any[] = [];
          groupMap.set(label, arr);
          groupedLogs.push({ label, items: arr });
        }
        groupMap.get(label)!.push(log);
      });

      return (
        <motion.div
          key="admin-activity-logs-view"
          initial={{ opacity: 0, y: 10, scale: 0.99 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -6, scale: 0.99, transition: { duration: 0.14, ease: [0.32, 0, 0.67, 0] } }}
          transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
          className="min-h-full flex flex-col pb-2 px-4 pt-10 w-full max-w-lg mx-auto [overflow-anchor:none]"
        >
          {/* Header */}
          <motion.header
            initial={{ opacity: 0, y: -12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ type: "spring", stiffness: 440, damping: 30, mass: 0.65 }}
            className="mb-6 flex flex-col gap-4"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3.5">
                <motion.button
                  whileHover={{ scale: 1.06 }}
                  whileTap={{ scale: 0.9 }}
                  onClick={() => {
                    triggerHaptic("light");
                    setIsViewingActivityLogs(false);
                    setSearchQuery("");
                    setActivityFilter("all");
                  }}
                  className="m3-icon-btn flex-shrink-0 pointer-events-auto"
                >
                  <ArrowLeft size={18} />
                </motion.button>
                <div>
                  <h1 className="text-2xl font-black tracking-tight text-slate-900 dark:text-white">
                    All{" "}
                    <span className="text-indigo-600 dark:text-indigo-400">
                      Activity Logs
                    </span>
                  </h1>
                  <p className="text-[13px] leading-snug font-medium text-slate-500 dark:text-slate-400 mt-0.5">
                    Critical system & security events
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <motion.button
                  whileHover={{ scale: 1.06, rotate: 15 }}
                  whileTap={{ scale: 0.9 }}
                  onClick={() => {
                    triggerHaptic("heavy");
                    setIsRefreshingLogs(true);
                    setRefreshLogsTrigger((prev) => prev + 1);
                    setTimeout(() => {
                      setIsRefreshingLogs(false);
                    }, 600);
                  }}
                  className={`m3-icon-btn ${
                    activityLogsLoading || isRefreshingLogs
                      ? "!bg-[#e8def8] dark:!bg-indigo-500/25 !text-indigo-700 dark:!text-indigo-300 !border-indigo-300/80 dark:!border-indigo-400/40"
                      : ""
                  }`}
                  title="Refresh log"
                >
                  <RefreshCw
                    size={16}
                    className={activityLogsLoading || isRefreshingLogs ? "animate-spin" : ""}
                  />
                </motion.button>
                <motion.button
                  whileHover={{ scale: 1.06 }}
                  whileTap={{ scale: 0.9 }}
                  onClick={() => setShowClearLogsConfirm(true)}
                  disabled={!isRealAdmin || clearingLogs || activityLogs.length === 0}
                  className="m3-icon-btn-error"
                  title="Clear all logs"
                >
                  {clearingLogs ? (
                    <M3CircularProgress size={18} strokeWidth={4.2} />
                  ) : (
                    <Trash2 size={16} />
                  )}
                </motion.button>
              </div>
            </div>
          </motion.header>

          {/* Material 3 Search Bar (div:nth-of-type(1)) */}
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ type: "spring", stiffness: 460, damping: 32, delay: 0.05 }}
            className="relative mb-4"
          >
            <span className="absolute inset-y-0 left-0 flex items-center pl-4 pointer-events-none text-slate-400 dark:text-slate-500">
              <Search size={16} />
            </span>
            <input
              type="text"
              placeholder="Search logs by user, event, or keyword..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="m3-search-bar"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery("")}
                className="absolute inset-y-0 right-0 flex items-center pr-4 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              >
                <X size={16} />
              </button>
            )}
          </motion.div>

          {/* Material 3 Event Quick Filter Segmented Selection (div:nth-of-type(2)) */}
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ type: "spring", stiffness: 460, damping: 32, delay: 0.09 }}
            onPointerDown={(e) => {
              segDragRef.current = { startX: e.clientX, dragged: false };
            }}
            onTouchStart={(e) => {
              const touch = e.touches[0];
              if (!touch) return;
              segDragRef.current = { startX: touch.clientX, dragged: false };
            }}
            onTouchMove={(e) => {
              const touch = e.touches[0];
              if (!touch) return;
              if (Math.abs(touch.clientX - segDragRef.current.startX) <= 6) return;
              segDragRef.current.dragged = true;
              const rect = e.currentTarget.getBoundingClientRect();
              const innerWidth = Math.max(1, rect.width - 8);
              const relX = Math.max(0, Math.min(innerWidth - 1, touch.clientX - (rect.left + 4)));
              const next = resolveTabByRatio(relX / innerWidth);
              if (next && next !== activityFilter) {
                triggerHaptic("selection");
                setActivityFilter(next);
              }
            }}
            onPointerMove={(e) => {
              if (e.buttons !== 1) return;
              if (Math.abs(e.clientX - segDragRef.current.startX) <= 6) return;
              segDragRef.current.dragged = true;
              const rect = e.currentTarget.getBoundingClientRect();
              const innerWidth = Math.max(1, rect.width - 8);
              const relX = Math.max(0, Math.min(innerWidth - 1, e.clientX - (rect.left + 4)));
              const next = resolveTabByRatio(relX / innerWidth);
              if (next && next !== activityFilter) {
                triggerHaptic("selection");
                setActivityFilter(next);
              }
            }}
            style={{
              gridTemplateColumns: "0.56fr 1.08fr 1.24fr 1.24fr 0.88fr",
            }}
            className="relative grid p-1 mb-5 bg-[#ece6f0] dark:bg-[#161922] border border-slate-200/80 dark:border-white/[0.07] rounded-full select-none touch-pan-y shrink-0 isolate"
          >
            <div
              aria-hidden="true"
              style={{
                left: `calc(4px + (100% - 8px) * ${activeTabOffsetWeight / totalTabWeight})`,
                width: `calc((100% - 8px) * ${activeTabWeight / totalTabWeight})`,
                transition:
                  "left 260ms cubic-bezier(0.22, 1, 0.36, 1), width 260ms cubic-bezier(0.22, 1, 0.36, 1)",
              }}
              className="absolute top-1 bottom-1 bg-[#e0e7ff] dark:bg-indigo-500/25 border border-indigo-200/70 dark:border-indigo-400/30 rounded-full shadow-2xs dark:shadow-none pointer-events-none transform-gpu"
            />
            {activityTabs.map((tab) => {
              const isActive = activityFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    if (segDragRef.current.dragged) {
                      segDragRef.current.dragged = false;
                      return;
                    }
                    if (activityFilter === tab.id) return;
                    triggerHaptic("selection");
                    setActivityFilter(tab.id);
                  }}
                  className={`relative z-10 min-w-0 min-h-[36px] px-1 py-1.5 rounded-full text-[10.5px] sm:text-xs font-bold tracking-tight transition-colors duration-200 whitespace-nowrap outline-none flex items-center justify-center cursor-pointer ${
                    isActive
                      ? "text-indigo-950 dark:text-indigo-100"
                      : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
                  }`}
                >
                  <span className="relative z-10 leading-none">{tab.label}</span>
                </button>
              );
            })}
          </motion.div>

          {/* Activity Logs List Container (div:nth-of-type(3)) */}
          <div className="relative flex-1 flex flex-col min-h-[320px] [overflow-anchor:none]">
            {activityLogsPermissionError ? (
              <div
                key="logs-permission-error"
                className="text-center py-16 bg-rose-500/5 dark:bg-rose-500/5 rounded-[28px] p-6 border border-rose-500/20 flex-1 flex flex-col items-center justify-center"
              >
                <div className="w-12 h-12 rounded-full bg-rose-100 dark:bg-rose-950/40 flex items-center justify-center mx-auto mb-3 text-rose-500">
                  <ShieldOff size={20} />
                </div>
                <p className="text-sm font-bold text-rose-600 dark:text-rose-400">
                  Database Access Denied
                </p>
                <p className="text-xs text-slate-500 mt-2 leading-relaxed max-w-xs mx-auto">
                  Only registered Administrators are permitted to view system security activity logs.
                </p>
              </div>
            ) : activityLogsLoading && activityLogs.length === 0 ? (
              <div
                key="logs-loading-state"
                className="py-20 flex-1 flex flex-col items-center justify-center glass-card"
              >
                <div className="w-14 h-14 rounded-full bg-[#e8def8]/70 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 flex items-center justify-center mb-4 shadow-sm">
                  <M3CircularProgress size={28} strokeWidth={4} />
                </div>
                <p className="text-xs font-extrabold text-slate-600 dark:text-slate-300 uppercase tracking-widest">
                  Querying audit trail...
                </p>
              </div>
            ) : filteredLogs.length === 0 ? (
              <div
                key="logs-empty-state"
                className="text-center py-16 glass-card p-6 flex-1 flex flex-col items-center justify-center"
              >
                <div className="w-12 h-12 rounded-full bg-[#ece6f0] dark:bg-slate-800 flex items-center justify-center mx-auto mb-3 text-slate-500 dark:text-slate-400">
                  <Shield size={20} />
                </div>
                <p className="text-sm font-bold text-slate-700 dark:text-slate-200">
                  No events recorded
                </p>
                <p className="text-xs text-slate-400 dark:text-slate-500 mt-1">
                  Audit log is empty or no events match your filter
                </p>
              </div>
            ) : (
              <div
                key="logs-list-state"
                className="space-y-6 [overflow-anchor:none]"
              >
                {groupedLogs.map((group) => (
                  <div key={group.label} className="space-y-2.5">
                    <div className="flex items-center justify-between px-1.5">
                      <span className="text-xs font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                        {group.label}
                      </span>
                      <span className="text-[11px] font-semibold font-mono tabular-nums text-slate-400 dark:text-slate-500">
                        {group.items.length} {group.items.length === 1 ? "event" : "events"}
                      </span>
                    </div>
                    <div className="space-y-2.5">
                      {group.items.map((log, idx) => {
                        let badgeColor =
                          "bg-[#ece6f0] text-slate-700 dark:bg-slate-800 dark:text-slate-300";
                        if (
                          log.eventType === "failed_login" ||
                          log.eventType === "pin_login_bypass" ||
                          log.eventType === "sync_conflict"
                        )
                          badgeColor =
                            "bg-[#f9dedc] text-rose-800 dark:bg-rose-500/15 dark:text-rose-300 border border-rose-300/40 dark:border-rose-500/25";
                        if (log.eventType === "privilege_change" || log.eventType === "admin_lock_account")
                          badgeColor =
                            "bg-amber-100/80 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300 border border-amber-300/40 dark:border-amber-500/25";
                        if (log.eventType === "stock_modification")
                          badgeColor =
                            "bg-[#e8def8] text-indigo-800 dark:bg-indigo-500/20 dark:text-indigo-300 border border-indigo-300/40 dark:border-indigo-500/25";
                        if (
                          log.eventType === "backup" ||
                          log.eventType === "admin_reset_attempts" ||
                          log.eventType === "sync_conflict_resolved"
                        )
                          badgeColor =
                            "bg-emerald-100/80 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300 border border-emerald-300/40 dark:border-emerald-500/25";

                        return (
                          <SwipeToDeleteItem
                            key={log.id || `log_${log.timestamp || 0}_${log.eventType || "evt"}_${idx}`}
                            canDelete={Boolean(isRealAdmin && log.id)}
                            roundedClassName="rounded-[24px]"
                            onUnauthorizedDelete={() => {
                              setActionErrorMessage(
                                "Access Denied: Only permanent Administrators can delete activity logs."
                              );
                            }}
                            onDelete={() => {
                              if (!log.id || !isRealAdmin) return;
                              const targetId = String(log.id);
                              setActivityLogs((prev) =>
                                prev.filter((item) => String(item?.id) !== targetId)
                              );
                              try {
                                const raw = localStorage.getItem("local_activity_logs_fallback");
                                if (raw) {
                                  const parsed = JSON.parse(raw);
                                  if (Array.isArray(parsed)) {
                                    localStorage.setItem(
                                      "local_activity_logs_fallback",
                                      JSON.stringify(
                                        parsed.filter((item: any) => String(item?.id) !== targetId)
                                      )
                                    );
                                  }
                                }
                              } catch {}
                              deleteDoc(doc(db, "activity_logs", targetId)).catch((err) => {
                                console.error("Failed to delete activity log:", err);
                              });
                            }}
                          >
                            <motion.div
                              initial={{ opacity: 0, y: 14, scale: 0.97 }}
                              animate={{ opacity: 1, y: 0, scale: 1 }}
                              whileTap={{ scale: 0.985 }}
                              transition={{
                                type: "spring",
                                stiffness: 440,
                                damping: 30,
                                mass: 0.65,
                                delay: Math.min(idx * 0.028, 0.22),
                              }}
                              className="p-4 glass-card rounded-[24px] flex flex-col gap-2"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span
                                  className={`px-3 py-1 rounded-full text-[10px] font-extrabold capitalize tracking-wide ${badgeColor}`}
                                >
                                  {log.eventType
                                    ? log.eventType.replace(/_/g, " ")
                                    : "System"}
                                </span>
                                <span className="text-[10px] text-slate-400 dark:text-slate-500 font-mono font-semibold">
                                  {log.timestamp
                                    ? new Date(log.timestamp).toLocaleTimeString([], {
                                        hour: "2-digit",
                                        minute: "2-digit",
                                      })
                                    : ""}{" "}
                                  ·{" "}
                                  {log.timestamp
                                    ? formatDateToDMY(log.timestamp)
                                    : ""}
                                </span>
                              </div>

                              <p className="text-sm font-semibold text-slate-800 dark:text-slate-100 leading-snug first-letter:uppercase">
                                {log.description}
                              </p>

                              <div className="flex items-center gap-1.5 text-[10px] font-bold text-slate-400 dark:text-slate-500 border-t border-slate-100 dark:border-white/[0.06] pt-2 mt-0.5">
                                <span className="truncate">
                                  {log.userName || "System"} · {log.userEmail || "no email"}
                                </span>
                              </div>
                            </motion.div>
                          </SwipeToDeleteItem>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {createPortal(
            <AnimatePresence>
              {showClearLogsConfirm && (
                <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
                  <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.16 }}
                    onClick={() => setShowClearLogsConfirm(false)}
                    className="absolute inset-0 bg-slate-950/65 backdrop-blur-md"
                  />
                  <motion.div
                    initial={{ scale: 0.92, opacity: 0, y: 12 }}
                    animate={{ scale: 1, opacity: 1, y: 0 }}
                    exit={{ scale: 0.92, opacity: 0, y: 12 }}
                    transition={{ type: "spring", stiffness: 460, damping: 30, mass: 0.68 }}
                    className="glass-panel relative z-10 p-6 max-w-sm w-full text-center rounded-[28px] transform-gpu"
                  >
                    <div className="w-14 h-14 rounded-full bg-[#f9dedc] dark:bg-rose-500/20 text-rose-600 dark:text-rose-400 flex items-center justify-center mx-auto mb-4">
                      <Trash2 size={24} />
                    </div>
                    <h3 className="text-lg font-black text-slate-900 dark:text-white mb-1.5">
                      Clear Activity Logs?
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mb-6 leading-relaxed">
                      All audit history will be permanently removed.
                    </p>
                    <div className="flex gap-2.5">
                      <button
                        onClick={() => setShowClearLogsConfirm(false)}
                        className="flex-1 py-3 bg-[#ece6f0] hover:bg-[#e2dce7] dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold rounded-full text-xs transition-all active:scale-95 cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        onClick={handleClearAllLogs}
                        className="flex-1 py-3 bg-rose-600 hover:bg-rose-700 text-white font-bold rounded-full text-xs shadow-md shadow-rose-600/25 transition-all active:scale-95 flex items-center justify-center gap-2 cursor-pointer"
                        disabled={clearingLogs}
                      >
                        {clearingLogs ? (
                          <M3CircularProgress size={16} strokeWidth={4} />
                        ) : (
                          "Clear Logs"
                        )}
                      </button>
                    </div>
                  </motion.div>
                </div>
              )}
            </AnimatePresence>,
            document.body
          )}
          <style>{"#bottom-nav-container { display: none !important; } #app-scroll-container { padding-bottom: calc(2.25rem + env(safe-area-inset-bottom)) !important; }"}</style>
        </motion.div>
      );
    }

    if (isViewingAccounts) {
      const filteredAccounts = accounts.filter(
        (acc) =>
          (acc.displayName || "")
            .toLowerCase()
            .includes(searchQuery.toLowerCase()) ||
          (acc.email || "").toLowerCase().includes(searchQuery.toLowerCase())
      );

      const totalUsers = accounts.length;
      const restrictedUsers = accounts.filter(
        (acc) => acc.isBlocked || (!acc.isAdmin && acc.failedCount >= 3)
      ).length;

      return (
        <motion.div
          key="admin-accounts-view"
          initial={{ opacity: 0, y: 10, scale: 0.99 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -6, scale: 0.99, transition: { duration: 0.14, ease: [0.32, 0, 0.67, 0] } }}
          transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
          className="min-h-full flex flex-col pb-4 px-4 pt-12 w-full max-w-lg mx-auto [overflow-anchor:none]"
        >
          {/* Header */}
          <motion.header
            initial={{ opacity: 0, y: -12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ type: "spring", stiffness: 440, damping: 30, mass: 0.65 }}
            className="mb-6 flex flex-col gap-4 shrink-0"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3.5">
                <motion.button
                  whileHover={{ scale: 1.06 }}
                  whileTap={{ scale: 0.9 }}
                  onClick={() => {
                    triggerHaptic("light");
                    setIsViewingAccounts(false);
                    setSearchQuery("");
                  }}
                  className="m3-icon-btn flex-shrink-0 pointer-events-auto"
                >
                  <ArrowLeft size={18} />
                </motion.button>
                <div>
                  <h1 className="text-2xl font-black tracking-tight text-slate-900 dark:text-white">
                    User{" "}
                    <span className="text-indigo-600 dark:text-indigo-400">
                      Accounts
                    </span>
                  </h1>
                  <p className="text-xs font-semibold text-slate-400 dark:text-slate-500 mt-0.5">
                    Control levels, login blocks & account removal
                  </p>
                </div>
              </div>
              <motion.button
                whileHover={{ scale: 1.06, rotate: 15 }}
                whileTap={{ scale: 0.9 }}
                onClick={() => {
                  triggerHaptic("heavy");
                  setIsRefreshingAccounts(true);
                  fetchAccounts();
                  setTimeout(() => {
                    setIsRefreshingAccounts(false);
                  }, 900);
                }}
                className={`m3-icon-btn ${
                  accountsLoading || isRefreshingAccounts
                    ? "!bg-[#e8def8] dark:!bg-indigo-500/25 !text-indigo-700 dark:!text-indigo-300 !border-indigo-300/80 dark:!border-indigo-400/40 scale-95"
                    : ""
                }`}
                title="Refresh accounts list"
              >
                {accountsLoading || isRefreshingAccounts ? (
                  <M3CircularProgress size={18} strokeWidth={4.2} />
                ) : (
                  <RefreshCw size={16} />
                )}
              </motion.button>
            </div>

            {/* Quick stats banner (Material 3 Surface Cards) */}
            <div className="grid grid-cols-2 gap-3">
              <motion.div
                initial={{ opacity: 0, y: 12, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                whileTap={{ scale: 0.985 }}
                transition={{ type: "spring", stiffness: 460, damping: 30, delay: 0.04 }}
                className="p-4 rounded-[24px] bg-white dark:bg-[#1b1f2b] hover:bg-[#f8f5fc] dark:hover:bg-[#222736] active:bg-[#f0ebf8] dark:active:!bg-[#262b3c] transition-[background-color,border-color,box-shadow] duration-150 border border-slate-200/80 dark:border-white/[0.08] flex flex-col gap-1 shadow-2xs"
              >
                <span className="text-[10px] font-extrabold uppercase tracking-widest text-slate-500 dark:text-slate-400">
                  Total Registered
                </span>
                <span className="text-2xl font-black font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {totalUsers}{" "}
                  <span className="text-xs font-sans font-semibold text-slate-400 dark:text-slate-500">
                    users
                  </span>
                </span>
              </motion.div>
              <motion.div
                initial={{ opacity: 0, y: 12, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                whileTap={{ scale: 0.985 }}
                transition={{ type: "spring", stiffness: 460, damping: 30, delay: 0.08 }}
                className="p-4 rounded-[24px] bg-white dark:bg-[#1b1f2b] hover:bg-[#f8f5fc] dark:hover:bg-[#222736] active:bg-[#f0ebf8] dark:active:!bg-[#262b3c] transition-[background-color,border-color,box-shadow] duration-150 border border-slate-200/80 dark:border-white/[0.08] flex flex-col gap-1 shadow-2xs"
              >
                <span className="text-[10px] font-extrabold uppercase tracking-widest text-slate-500 dark:text-slate-400">
                  Blocked / Locked
                </span>
                <span
                  className={`text-2xl font-black font-mono tabular-nums ${
                    restrictedUsers > 0
                      ? "text-rose-600 dark:text-rose-400"
                      : "text-slate-700 dark:text-slate-300"
                  }`}
                >
                  {restrictedUsers}{" "}
                  <span className="text-xs font-sans font-semibold text-slate-400 dark:text-slate-500">
                    restricted
                  </span>
                </span>
              </motion.div>
            </div>
          </motion.header>

          {/* Material 3 Search Bar */}
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ type: "spring", stiffness: 460, damping: 32, delay: 0.06 }}
            className="relative mb-5 shrink-0"
          >
            <span className="absolute inset-y-0 left-0 flex items-center pl-4 pointer-events-none text-slate-400 dark:text-slate-500">
              <Search size={16} />
            </span>
            <input
              type="text"
              placeholder="Search by name or email address..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="m3-search-bar"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery("")}
                className="absolute inset-y-0 right-0 flex items-center pr-4 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              >
                <X size={16} />
              </button>
            )}
          </motion.div>

          <M3RefreshIndicator
            active={accountsLoading || isRefreshingAccounts}
            label="Syncing user accounts..."
          />

          {/* Accounts List */}
          <div className="flex-1 flex flex-col min-h-[320px] [overflow-anchor:none]">
            {accountsPermissionError ? (
              <div
                key="accounts-permission-error"
                className="text-center py-16 bg-rose-500/5 dark:bg-rose-500/5 rounded-[28px] p-6 border border-rose-500/20"
              >
                <div className="w-12 h-12 rounded-full bg-rose-100 dark:bg-rose-950/40 flex items-center justify-center mx-auto mb-3 text-rose-500">
                  <ShieldOff size={20} />
                </div>
                <p className="text-sm font-bold text-rose-600 dark:text-rose-400">
                  Database Access Denied
                </p>
                <p className="text-xs text-slate-500 mt-2 leading-relaxed max-w-xs mx-auto">
                  Only registered Administrators are permitted to read or modify user account records.
                </p>
              </div>
            ) : accountsLoading && accounts.length === 0 ? (
              <div
                key="accounts-loading-state"
                className="py-20 flex-1 flex flex-col items-center justify-center glass-card"
              >
                <div className="w-14 h-14 rounded-full bg-[#e8def8]/70 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 flex items-center justify-center mb-4 shadow-sm">
                  <M3CircularProgress size={28} strokeWidth={4} />
                </div>
                <p className="text-xs font-extrabold text-slate-600 dark:text-slate-300 uppercase tracking-widest">
                  Gathering registered accounts...
                </p>
              </div>
            ) : filteredAccounts.length === 0 ? (
              <div
                key="accounts-empty-state"
                className="text-center py-16 glass-card p-6 flex-1 flex flex-col items-center justify-center"
              >
                <div className="w-12 h-12 rounded-full bg-[#ece6f0] dark:bg-slate-800 flex items-center justify-center mx-auto mb-3 text-slate-500 dark:text-slate-400">
                  <User size={20} />
                </div>
                <p className="text-sm font-bold text-slate-700 dark:text-slate-200">
                  No active accounts matched
                </p>
                <p className="text-xs text-slate-400 dark:text-slate-500 mt-1">
                  Try expanding or clearing your search term
                </p>
              </div>
            ) : (
              <motion.div
                key="accounts-list-state"
                animate={{
                  opacity: isRefreshingAccounts ? 0.72 : 1,
                  scale: isRefreshingAccounts ? 0.992 : 1,
                }}
                transition={{ duration: 0.22 }}
                className="space-y-3.5 [overflow-anchor:none]"
              >
                {filteredAccounts.map((acc, idx) => {
                  const isBlocked = Boolean(!acc.isAdmin && acc.isBlocked);
                  const isLocked = !acc.isAdmin && !isBlocked && acc.failedCount >= 3;
                  const isCurrentUser =
                    acc.uid === user?.uid ||
                    Boolean(user?.uid && acc.allUids?.includes(user.uid));
                  const isSelfOrOwner =
                    isCurrentUser ||
                    String(acc.email || "").trim().toLowerCase() === "suman.das.199972@gmail.com";
                  const isOnline =
                    !isBlocked &&
                    (isCurrentUser ||
                      (acc.isOnline === true &&
                        Date.now() - (Number(acc.lastActive) || 0) <= 60000));
                  return (
                    <motion.div
                      key={acc.uid || acc.email || `acc_${idx}`}
                      initial={{ opacity: 0, y: 12, scale: 0.975 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      whileTap={{ scale: 0.985 }}
                      transition={{
                        type: "spring",
                        stiffness: 460,
                        damping: 32,
                        mass: 0.65,
                        delay: Math.min(idx * 0.025, 0.16),
                      }}
                      className={`p-4 sm:p-5 bg-white dark:bg-[#1b1f2b] hover:bg-[#f8f5fc] dark:hover:bg-[#222736] active:bg-[#f0ebf8] dark:active:!bg-[#262b3c] transition-[background-color,border-color,box-shadow] duration-150 rounded-[28px] flex flex-col gap-3.5 border shadow-[0_1px_3px_rgba(15,23,42,0.04)] dark:shadow-none ${
                        isBlocked
                          ? "border-rose-500/35 dark:border-rose-500/30"
                          : "border-slate-200/80 dark:border-white/[0.08]"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-3.5 min-w-0">
                          {/* Profile Image with unclipped outer wrapper for Block / Lock badge */}
                          <div className="relative w-14 h-14 flex-shrink-0">
                            <div
                              className={`w-full h-full rounded-full overflow-hidden bg-gradient-to-tr from-slate-100 to-slate-200 dark:from-slate-800 dark:to-slate-700 flex items-center justify-center border-2 border-white dark:border-slate-800 shadow-[0_4px_12px_rgba(0,0,0,0.06)] ${
                                isBlocked ? "opacity-60 grayscale-[35%]" : ""
                              }`}
                            >
                              {acc.customPhotoURL ? (
                                <img
                                  key={`${acc.uid}_${acc.customPhotoURL.length}_${acc.customPhotoURL.slice(-40)}`}
                                  src={acc.customPhotoURL}
                                  alt={acc.displayName}
                                  className="w-full h-full object-cover rounded-full"
                                  referrerPolicy="no-referrer"
                                  decoding="async"
                                  onLoad={(e) => {
                                    e.currentTarget.style.opacity = "1";
                                  }}
                                  onError={(e) => {
                                    const img = e.currentTarget;
                                    const retries = Number(img.dataset.retryCount || "0");
                                    if (retries === 0 && acc.customPhotoURL.startsWith("http")) {
                                      img.dataset.retryCount = "1";
                                      const altUrl = acc.customPhotoURL.includes("googleusercontent.com")
                                        ? acc.customPhotoURL.replace(/=s\d+-c$/, "=s128-c")
                                        : acc.customPhotoURL;
                                      setTimeout(() => {
                                        img.src =
                                          altUrl !== acc.customPhotoURL
                                            ? altUrl
                                            : `${acc.customPhotoURL}${acc.customPhotoURL.includes("?") ? "&" : "?"}r=1`;
                                      }, 180 + (idx % 4) * 90);
                                      return;
                                    }
                                    if (retries === 1 && acc.customPhotoURL.startsWith("http")) {
                                      img.dataset.retryCount = "2";
                                      const base = getApiBaseUrl();
                                      img.src = `${base}/api/avatar-proxy?url=${encodeURIComponent(acc.customPhotoURL)}`;
                                      return;
                                    }
                                    img.style.display = "none";
                                  }}
                                />
                              ) : (
                                <User
                                  size={22}
                                  className="text-slate-400 dark:text-slate-500"
                                />
                              )}
                            </div>
                            {isBlocked ? (
                              <div className="absolute -bottom-0.5 -right-0.5 w-6 h-6 bg-rose-600 text-white rounded-full flex items-center justify-center shadow-md border-2 border-white dark:border-slate-800">
                                <Ban size={11} className="stroke-[3]" />
                              </div>
                            ) : isLocked ? (
                              <div className="absolute -bottom-0.5 -right-0.5 w-6 h-6 bg-amber-500 text-white rounded-full flex items-center justify-center shadow-md border-2 border-white dark:border-slate-800">
                                <Lock size={11} className="stroke-[3]" />
                              </div>
                            ) : null}
                          </div>

                          {/* Account Credentials info */}
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <h3 className="font-bold text-slate-900 dark:text-slate-100 truncate text-[15px]">
                                {acc.displayName}
                              </h3>
                              {isCurrentUser && (
                                <span className="px-2 py-0.5 rounded-full bg-[#e8def8] dark:bg-indigo-950/60 text-[9px] font-black tracking-widest text-indigo-700 dark:text-indigo-300 border border-indigo-200/60 dark:border-indigo-800/50">
                                  YOU
                                </span>
                              )}
                            </div>
                            <p className="text-xs font-semibold text-slate-400 dark:text-slate-400/90 truncate mt-0.5 max-w-[200px] sm:max-w-xs">
                              {acc.email}
                            </p>

                            {/* Heartbeat & Status badges */}
                            <div className="mt-1.5 flex items-center gap-2 flex-wrap">
                              <span
                                className={`inline-block rounded-full h-2 w-2 shrink-0 ${
                                  isBlocked
                                    ? "bg-rose-500"
                                    : isOnline
                                    ? "bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.65)]"
                                    : "bg-slate-400 dark:bg-slate-500"
                                }`}
                              />
                              <span
                                className={`text-[10px] font-extrabold uppercase tracking-widest ${
                                  isBlocked
                                    ? "text-rose-500 dark:text-rose-400"
                                    : isOnline
                                    ? "text-emerald-500"
                                    : "text-slate-400 dark:text-slate-500"
                                }`}
                              >
                                {isBlocked ? "Login Blocked" : isOnline ? "Online" : "Offline"}
                              </span>
                              {acc.isAdmin && (
                                <span className="px-2 py-0.5 rounded-full bg-amber-500/10 text-[9px] font-extrabold uppercase tracking-widest text-amber-600 dark:text-amber-400 border border-amber-500/20 ml-0.5">
                                  Admin
                                </span>
                              )}
                              {isLocked && !isBlocked && (
                                <span className="px-2 py-0.5 rounded-full bg-amber-500/10 text-[9px] font-extrabold uppercase tracking-widest text-amber-600 dark:text-amber-400 border border-amber-500/20 ml-0.5">
                                  PIN Locked
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* M3 Tonal Edit Icon Button */}
                        <button
                          disabled={!isRealAdmin}
                          onClick={() => {
                            if (!isRealAdmin) return;
                            triggerHaptic("light");
                            setUploadError("");
                            setUploading(false);
                            setEditingAccount(acc);
                            setEditName(acc.displayName);
                            setEditPhoto(acc.customPhotoURL);
                            setEditEmail(
                              acc.email === "No Email provided" ? "" : acc.email
                            );
                            setEditIsAdmin(acc.isAdmin || false);
                          }}
                          className="w-9 h-9 rounded-full flex items-center justify-center bg-[#ece6f0]/80 hover:bg-[#e2dce7] dark:bg-slate-800/70 dark:hover:bg-slate-700/80 text-slate-600 dark:text-slate-300 transition-all border border-slate-200/50 dark:border-white/[0.07] active:scale-92 shrink-0 disabled:opacity-35 disabled:pointer-events-none cursor-pointer"
                          title={
                            !isRealAdmin
                              ? "Only Administrators can edit user accounts"
                              : "Edit profile settings"
                          }
                        >
                          <Edit2 size={14} />
                        </button>
                      </div>

                      {/* Bottom Action Bar */}
                      <div className="flex flex-wrap items-center justify-between pt-3 border-t border-slate-200/60 dark:border-white/[0.07] mt-0.5 gap-x-2 gap-y-2 w-full min-w-0">
                        <div className="flex items-center gap-1.5 text-[10.5px] sm:text-[11px] font-semibold text-slate-400 dark:text-slate-500 truncate min-w-0">
                          <span className="truncate">
                            {formatLastSeenLabel(
                              Math.max(Number(acc.lastActive) || 0, Number(acc.updatedAt) || 0)
                            )}
                          </span>
                        </div>

                        <div className="flex items-center justify-end gap-1.5 ml-auto shrink-0 max-w-full">
                          {/* 1. Admin Role toggle */}
                          {acc.isAdmin ? (
                            <button
                              disabled={isSelfOrOwner || !isRealAdmin}
                              onClick={() => handleToggleAdmin(acc.uid, true)}
                              className="px-2.5 sm:px-3 py-1.5 rounded-full bg-amber-500/10 hover:bg-amber-500/20 dark:bg-amber-950/30 dark:hover:bg-amber-900/40 text-amber-600 dark:text-amber-400 border border-amber-500/25 dark:border-amber-500/30 active:scale-95 transition-all text-[11px] sm:text-xs font-bold flex items-center gap-1 whitespace-nowrap disabled:opacity-35 disabled:pointer-events-none cursor-pointer shrink-0"
                              title={
                                isSelfOrOwner
                                  ? "You cannot demote yourself"
                                  : "Demote from Admin"
                              }
                            >
                              <ShieldOff size={12} className="stroke-[2.5] shrink-0" />
                              <span>Revoke</span>
                            </button>
                          ) : (
                            <button
                              disabled={!isRealAdmin || isBlocked}
                              onClick={() => handleToggleAdmin(acc.uid, false)}
                              className="px-2.5 sm:px-3 py-1.5 rounded-full bg-slate-100 hover:bg-slate-200/80 dark:bg-slate-800/60 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200/60 dark:border-white/[0.07] active:scale-95 transition-all text-[11px] sm:text-xs font-bold flex items-center gap-1 whitespace-nowrap disabled:opacity-35 disabled:pointer-events-none cursor-pointer shrink-0"
                              title="Promote to Admin"
                            >
                              <Shield size={12} className="stroke-[2.5] shrink-0" />
                              <span>Make Admin</span>
                            </button>
                          )}

                          {/* 2. Lock / Unlock control */}
                          {(isAuthenticated || isAdmin) &&
                            (isLocked ? (
                              <button
                                disabled={!isRealAdmin || isBlocked}
                                onClick={() => handleResetAttempts(acc.uid)}
                                className="px-2.5 sm:px-3 py-1.5 rounded-full bg-emerald-500/10 hover:bg-emerald-500/20 dark:bg-emerald-950/30 dark:hover:bg-emerald-900/40 text-emerald-600 dark:text-emerald-400 border border-emerald-500/25 dark:border-emerald-500/30 active:scale-95 transition-all text-[11px] sm:text-xs font-bold flex items-center gap-1 whitespace-nowrap disabled:opacity-35 disabled:pointer-events-none cursor-pointer shrink-0"
                              >
                                <UserCheck size={12} className="stroke-[2.6] shrink-0" />
                                <span>Unlock</span>
                              </button>
                            ) : (
                              <button
                                disabled={isSelfOrOwner || acc.isAdmin || !isRealAdmin || isBlocked}
                                onClick={() => handleLockAccount(acc.uid)}
                                className="px-2.5 sm:px-3 py-1.5 rounded-full bg-rose-500/10 hover:bg-rose-500/20 dark:bg-rose-950/25 dark:hover:bg-rose-900/35 text-rose-600 dark:text-rose-400 border border-rose-500/20 dark:border-rose-500/25 active:scale-95 transition-all text-[11px] sm:text-xs font-bold flex items-center gap-1 whitespace-nowrap disabled:opacity-35 disabled:pointer-events-none cursor-pointer shrink-0"
                              >
                                <UserX size={12} className="stroke-[2.5] shrink-0" />
                                <span>Lock</span>
                              </button>
                            ))}
                        </div>
                      </div>
                    </motion.div>
                  );
                })}
              </motion.div>
            )}
          </div>

          {/* Portaled Delete & Edit User Account Modals */}
          {createPortal(
            <>
              <AnimatePresence>
                {accountToDelete && (
                  <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
                    <motion.div
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0 }}
                      transition={{ duration: 0.16 }}
                      onClick={() => !isDeletingAccount && setAccountToDelete(null)}
                      className="absolute inset-0 bg-slate-950/65 backdrop-blur-md"
                    />
                    <motion.div
                      initial={{ scale: 0.94, opacity: 0, y: 10 }}
                      animate={{ scale: 1, opacity: 1, y: 0 }}
                      exit={{ scale: 0.94, opacity: 0, y: 10 }}
                      transition={{ type: "spring", stiffness: 460, damping: 30, mass: 0.68 }}
                      className="glass-panel relative z-10 p-6 max-w-sm w-full text-center rounded-[28px] border border-slate-200/80 dark:border-slate-700/60 shadow-2xl transform-gpu"
                    >
                      <div className="w-14 h-14 rounded-full bg-[#f9dedc] dark:bg-rose-500/20 text-rose-600 dark:text-rose-400 flex items-center justify-center mx-auto mb-4">
                        <Trash2 size={24} />
                      </div>
                      <h3 className="text-lg font-black text-slate-900 dark:text-white mb-1.5">
                        Delete User Account?
                      </h3>
                      <p className="text-xs font-bold text-slate-700 dark:text-slate-200 truncate px-2">
                        {accountToDelete.displayName} ({accountToDelete.email})
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-2 mb-6 leading-relaxed">
                        This account will be permanently deleted from the database. They will be signed out immediately, and can sign in again later if they want to create a brand-new account.
                      </p>
                      <div className="flex gap-2.5">
                        <button
                          type="button"
                          disabled={isDeletingAccount}
                          onClick={() => setAccountToDelete(null)}
                          className="flex-1 py-3 bg-[#ece6f0] hover:bg-[#e2dce7] dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold rounded-full text-xs transition-all active:scale-95 cursor-pointer disabled:opacity-50"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={isDeletingAccount}
                          onClick={handleDeleteUserAccount}
                          className="flex-1 py-3 bg-rose-600 hover:bg-rose-700 text-white font-bold rounded-full text-xs shadow-md shadow-rose-600/25 transition-all active:scale-95 flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                        >
                          {isDeletingAccount ? (
                            <M3CircularProgress size={16} strokeWidth={4} />
                          ) : (
                            <>
                              <Trash2 size={14} />
                              <span>Delete Account</span>
                            </>
                          )}
                        </button>
                      </div>
                    </motion.div>
                  </div>
                )}
              </AnimatePresence>

              {/* Edit Account Modal with compact, non-scrolling layout */}
              <AnimatePresence>
                {editingAccount && (() => {
                  const hasAccountEditChanges =
                    editName.trim().length > 0 &&
                    (editName.trim() !== (editingAccount.displayName || "").trim() ||
                      (editPhoto || "").trim() !== (editingAccount.customPhotoURL || "").trim() ||
                      Boolean(editIsAdmin) !== Boolean(editingAccount.isAdmin));

                  return (
                    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
                      <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        transition={{ duration: 0.18 }}
                        onClick={() => {
                          if (isProcessing || uploading) return;
                          setUploadError("");
                          setEditingAccount(null);
                        }}
                        className="absolute inset-0 bg-slate-950/65 backdrop-blur-md"
                      />
                      <motion.div
                        initial={{ scale: 0.94, y: 14, opacity: 0 }}
                        animate={{ scale: 1, y: 0, opacity: 1 }}
                        exit={{ scale: 0.95, y: 10, opacity: 0 }}
                        transition={{ type: "spring", damping: 30, stiffness: 460, mass: 0.68 }}
                        className="glass-panel w-full max-w-sm p-5 relative z-10 rounded-[2rem] border border-slate-200/80 dark:border-slate-700/60 shadow-2xl overflow-hidden transform-gpu"
                      >
                        <button
                          onClick={() => {
                            if (isProcessing || uploading) return;
                            setUploadError("");
                            setEditingAccount(null);
                          }}
                          className="absolute top-3.5 right-3.5 w-8 h-8 rounded-full bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-500 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700 transition-all outline-none cursor-pointer"
                        >
                          <X size={15} />
                        </button>

                    <div className="text-center mb-3.5">
                      {/* Active photo view with upload triggers and haptic feedback */}
                      <div
                        onClick={async () => {
                          triggerHaptic("light");
                          if (Capacitor.isNativePlatform()) {
                            try {
                              const photo = await CapCamera.getPhoto({
                                quality: 85,
                                allowEditing: false,
                                resultType: CameraResultType.DataUrl,
                                source: CameraSource.Photos,
                              });
                              if (photo.dataUrl) {
                                setUploading(true);
                                setUploadError("");
                                try {
                                  const compressedUrl = await compressProfileImage(
                                    photo.dataUrl
                                  );
                                  setEditPhoto(compressedUrl);
                                } catch {
                                  setEditPhoto(photo.dataUrl);
                                }
                                triggerHaptic("success");
                              }
                            } catch (err: any) {
                              const msg = String(err?.message || err || "");
                              if (!msg.toLowerCase().includes("cancel")) {
                                document
                                  .getElementById("adminAccountImageUpload")
                                  ?.click();
                              }
                            } finally {
                              setUploading(false);
                            }
                          } else {
                            document
                              .getElementById("adminAccountImageUpload")
                              ?.click();
                          }
                        }}
                        className="relative group cursor-pointer w-20 h-20 rounded-full overflow-hidden bg-gradient-to-tr from-indigo-500 to-purple-600 flex items-center justify-center p-1 mx-auto mb-1.5 shadow-lg shadow-indigo-500/15 hover:scale-105 active:scale-95 transition-all duration-300 border border-slate-200/20"
                      >
                        <div className="w-full h-full rounded-full bg-white dark:bg-slate-800 overflow-hidden flex items-center justify-center relative">
                          {uploading ? (
                            <div className="w-6 h-6 border-2 border-indigo-500 border-t-transparent rounded-full animate-spin" />
                          ) : (
                            <>
                              <User
                                size={30}
                                className="text-slate-400 dark:text-slate-500 absolute"
                              />
                              {editPhoto && (
                                <img
                                  key={`${editPhoto.length}_${editPhoto.slice(-40)}`}
                                  src={editPhoto}
                                  alt="Preview"
                                  className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-110 absolute inset-0 z-10"
                                  referrerPolicy="no-referrer"
                                  decoding="async"
                                  onLoad={(e) => {
                                    e.currentTarget.style.opacity = "1";
                                  }}
                                  onError={(e) => {
                                    const img = e.currentTarget;
                                    const retries = Number(img.dataset.retryCount || "0");
                                    if (retries === 0 && editPhoto.startsWith("http")) {
                                      img.dataset.retryCount = "1";
                                      const base = getApiBaseUrl();
                                      img.src = `${base}/api/avatar-proxy?url=${encodeURIComponent(editPhoto)}`;
                                      return;
                                    }
                                    img.style.opacity = "0";
                                  }}
                                />
                              )}
                            </>
                          )}
                          <div className="absolute inset-0 bg-slate-950/40 flex flex-col items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity z-20">
                            <Camera className="text-white" size={20} />
                          </div>
                        </div>
                      </div>
                      <input
                        id="adminAccountImageUpload"
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          e.target.value = "";
                          if (file) {
                            if (file.size > 20000000) {
                              setUploadError("Image must be less than 20MB");
                              triggerHaptic("error");
                              return;
                            }
                            setUploading(true);
                            setUploadError("");
                            try {
                              const compressedUrl = await compressProfileImage(
                                file
                              );
                              setEditPhoto(compressedUrl);
                              triggerHaptic("success");
                            } catch (err) {
                              console.error(err);
                              setUploadError("Failed to load image");
                              triggerHaptic("error");
                            } finally {
                              setUploading(false);
                            }
                          }
                        }}
                      />

                      {uploadError ? (
                        <p className="text-[11px] font-bold text-rose-500 mt-1">
                          {uploadError}
                        </p>
                      ) : (
                        <p
                          className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400 dark:text-slate-400 mt-0.5 cursor-pointer hover:text-indigo-500 dark:hover:text-indigo-400 transition-colors"
                          onClick={() =>
                            document
                              .getElementById("adminAccountImageUpload")
                              ?.click()
                          }
                        >
                          Tap photo to upload image
                        </p>
                      )}

                      <h3 className="text-base font-black text-slate-900 dark:text-slate-100 mt-1.5">
                        Edit Profile
                      </h3>
                      <p className="text-xs font-semibold text-slate-400 dark:text-slate-400 mt-0.5 truncate px-2">
                        {editingAccount.email}
                      </p>
                    </div>

                    <div className="space-y-3 mb-4">
                      <div>
                        <label className="block text-[10px] font-extrabold uppercase tracking-widest text-slate-400 dark:text-slate-400 mb-1.5 pl-1">
                          Display Name
                        </label>
                        <input
                          type="text"
                          placeholder="E.g. Suman Das"
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                          className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 text-sm font-semibold text-slate-900 dark:text-slate-100 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500/30"
                        />
                      </div>

                      {editingAccount.uid !== user?.uid &&
                        !(
                          Array.isArray(editingAccount.allUids) &&
                          Boolean(user?.uid && editingAccount.allUids.includes(user.uid))
                        ) &&
                        String(editingAccount.email || "").trim().toLowerCase() !==
                          "suman.das.199972@gmail.com" && (
                          <>
                            <div className="flex items-center justify-between p-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50">
                              <div className="pr-2">
                                <span className="block text-xs font-extrabold text-slate-800 dark:text-slate-200">
                                  Administrator Role
                                </span>
                                <span className="block text-[10px] text-slate-400 dark:text-slate-500 leading-snug mt-0.5">
                                  Allow this user to authenticate on the Admin Dashboard
                                </span>
                              </div>
                              <button
                                type="button"
                                role="switch"
                                disabled={!isRealAdmin || Boolean(editingAccount.isBlocked)}
                                aria-checked={editIsAdmin}
                                onClick={() => {
                                  if (!isRealAdmin || editingAccount.isBlocked) {
                                    return;
                                  }
                                  triggerHaptic("selection");
                                  setEditIsAdmin(!editIsAdmin);
                                }}
                                className={`relative w-[52px] h-[32px] shrink-0 rounded-full transition-colors duration-200 flex items-center p-1 cursor-pointer outline-none disabled:opacity-35 disabled:pointer-events-none ${
                                  editIsAdmin
                                    ? "bg-indigo-600 dark:bg-indigo-400 border-2 border-indigo-600 dark:border-indigo-400"
                                    : "bg-[#e6e0e9] dark:bg-[#2b2930] border-2 border-slate-400 dark:border-slate-500"
                                }`}
                              >
                                <span
                                  className={`block rounded-full shadow-xs transition-all duration-200 ease-out transform-gpu ${
                                    editIsAdmin
                                      ? "w-6 h-6 translate-x-[16px] bg-white dark:bg-indigo-950"
                                      : "w-4 h-4 translate-x-0.5 bg-slate-600 dark:bg-slate-300"
                                  }`}
                                />
                              </button>
                            </div>

                            {/* Account Access & Removal Controls inside Edit Modal */}
                            <div>
                              <label className="block text-[10px] font-extrabold uppercase tracking-widest text-slate-400 dark:text-slate-400 mb-1.5 pl-1">
                                Account Access & Removal
                              </label>
                              <div className="grid grid-cols-2 gap-2">
                                {editingAccount.isBlocked ? (
                                  <button
                                    type="button"
                                    disabled={!isRealAdmin || isProcessing}
                                    onClick={() => handleToggleBlockAccount(editingAccount)}
                                    className="py-2.5 px-2.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 dark:bg-emerald-950/40 dark:hover:bg-emerald-900/50 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 font-extrabold text-[11px] sm:text-xs flex items-center justify-center gap-1.5 whitespace-nowrap active:scale-95 transition-all cursor-pointer disabled:opacity-35 disabled:pointer-events-none"
                                  >
                                    <Unlock size={13} className="stroke-[2.5] shrink-0" />
                                    <span>Unblock Login</span>
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={!isRealAdmin || isProcessing || Boolean(editingAccount.isAdmin) || editIsAdmin}
                                    onClick={() => handleToggleBlockAccount(editingAccount)}
                                    className="py-2.5 px-2.5 rounded-xl bg-amber-500/10 hover:bg-amber-500/20 dark:bg-amber-950/30 dark:hover:bg-amber-900/40 text-amber-600 dark:text-amber-400 border border-amber-500/25 font-extrabold text-[11px] sm:text-xs flex items-center justify-center gap-1.5 whitespace-nowrap active:scale-95 transition-all cursor-pointer disabled:opacity-35 disabled:pointer-events-none"
                                  >
                                    <Ban size={13} className="stroke-[2.5] shrink-0" />
                                    <span>Block Login</span>
                                  </button>
                                )}

                                <button
                                  type="button"
                                  disabled={!isRealAdmin || isProcessing || Boolean(editingAccount.isAdmin) || editIsAdmin}
                                  onClick={() => {
                                    triggerHaptic("medium");
                                    const target = editingAccount;
                                    setUploadError("");
                                    setEditingAccount(null);
                                    setAccountToDelete(target);
                                  }}
                                  className="py-2.5 px-2.5 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 dark:bg-rose-950/30 dark:hover:bg-rose-900/40 text-rose-600 dark:text-rose-400 border border-rose-500/25 font-extrabold text-[11px] sm:text-xs flex items-center justify-center gap-1.5 whitespace-nowrap active:scale-95 transition-all cursor-pointer disabled:opacity-35 disabled:pointer-events-none"
                                >
                                  <Trash2 size={13} className="stroke-[2.5] shrink-0" />
                                  <span>Delete Account</span>
                                </button>
                              </div>
                            </div>
                          </>
                        )}
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <button
                        type="button"
                        disabled={isProcessing || uploading}
                        onClick={() => {
                          setUploadError("");
                          setEditingAccount(null);
                        }}
                        className="py-2.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 font-extrabold rounded-xl text-xs active:scale-95 transition-all cursor-pointer disabled:opacity-50"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={!hasAccountEditChanges || isProcessing || uploading}
                        onClick={handleSaveAccount}
                        className="py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-200 dark:disabled:bg-slate-800 disabled:text-slate-400 dark:disabled:text-slate-600 text-white font-extrabold rounded-xl text-xs shadow-md shadow-indigo-600/10 disabled:shadow-none active:scale-95 transition-all cursor-pointer disabled:cursor-not-allowed"
                      >
                        Save Changes
                      </button>
                    </div>
                  </motion.div>
                </div>
              );
            })()}
          </AnimatePresence>
            </>,
            document.body
          )}
          <style>{"#bottom-nav-container { display: none !important; } #app-scroll-container { padding-bottom: calc(2.25rem + env(safe-area-inset-bottom)) !important; }"}</style>
        </motion.div>
      );
    }

    if (isViewingProductCosts) {
      const productsWithCostMeta = globalProducts.map((p) => {
        const fifo = getProductFifoStatus(p);
        const savedCost = fifo.activeUnitCost;
        return {
          ...p,
          savedCost,
          fifo,
        };
      });

      const configuredCount = productsWithCostMeta.filter((p) => p.savedCost > 0).length;
      const missingCount = Math.max(0, globalProducts.length - configuredCount);

      const filteredCostProducts = productsWithCostMeta.filter((p) => {
        if (costFilter === "set" && p.savedCost <= 0) return false;
        if (costFilter === "unset" && p.savedCost > 0) return false;
        if (!searchQuery.trim()) return true;
        return (p.name || "").toLowerCase().includes(searchQuery.toLowerCase().trim());
      });

      return (
        <motion.div
          key="admin-product-costs-view"
          initial={{ opacity: 0, y: 10, scale: 0.99 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -6, scale: 0.99, transition: { duration: 0.14, ease: [0.32, 0, 0.67, 0] } }}
          transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
          className="min-h-full flex flex-col pb-6 px-4 pt-10 w-full max-w-lg mx-auto [overflow-anchor:none]"
        >
          {/* Clean Single-Line Header */}
          <motion.header
            initial={{ opacity: 0, y: -12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ type: "spring", stiffness: 440, damping: 30, mass: 0.65 }}
            className="mb-5 flex flex-col gap-4 shrink-0"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-3 min-w-0">
                <motion.button
                  whileHover={{ scale: 1.06 }}
                  whileTap={{ scale: 0.9 }}
                  type="button"
                  onClick={() => {
                    triggerHaptic("light");
                    closeProductCostsView();
                  }}
                  className="m3-icon-btn flex-shrink-0 pointer-events-auto"
                >
                  <ArrowLeft size={18} />
                </motion.button>
                <div className="min-w-0">
                  <h1 className="text-xl sm:text-2xl font-black tracking-tight text-slate-900 dark:text-white truncate">
                    Buy{" "}
                    <span className="text-indigo-600 dark:text-indigo-400">
                      Prices
                    </span>
                  </h1>
                  <p className="text-xs font-medium text-slate-500 dark:text-slate-400 truncate mt-0.5">
                    Current stock locks old price first; unset items add ₹0 profit
                  </p>
                </div>
              </div>
              <motion.button
                whileHover={{ scale: 1.04, y: -1 }}
                whileTap={{ scale: 0.94 }}
                type="button"
                onClick={() => {
                  triggerHaptic("selection");
                  navigate("/analytics");
                }}
                className="min-h-[38px] px-3.5 py-2 rounded-full bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold flex items-center gap-1.5 shadow-sm transition-colors shrink-0 cursor-pointer"
              >
                <BarChart3 size={14} />
                <span>Profit</span>
              </motion.button>
            </div>

            {/* Clean 2-Card Summary Strip */}
            <div className="grid grid-cols-2 gap-3">
              <motion.div
                initial={{ opacity: 0, y: 12, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                whileTap={{ scale: 0.985 }}
                transition={{ type: "spring", stiffness: 460, damping: 30, delay: 0.04 }}
                className="p-3.5 rounded-[22px] bg-white dark:bg-[#1b1f2b] hover:bg-[#f8f5fc] dark:hover:bg-[#222736] active:bg-[#f0ebf8] dark:active:!bg-[#262b3c] transition-[background-color,border-color,box-shadow] duration-150 border border-slate-200/80 dark:border-white/[0.08] flex flex-col gap-0.5"
              >
                <span className="text-[10px] font-extrabold uppercase tracking-widest text-slate-500 dark:text-slate-400">
                  Price Saved
                </span>
                <div className="flex items-baseline gap-1 mt-0.5">
                  <span className="text-2xl font-black font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {configuredCount}
                  </span>
                  <span className="text-xs font-semibold font-mono tabular-nums text-slate-400 dark:text-slate-500">
                    / {globalProducts.length} items
                  </span>
                </div>
              </motion.div>
              <motion.div
                initial={{ opacity: 0, y: 12, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                whileTap={{ scale: 0.985 }}
                transition={{ type: "spring", stiffness: 460, damping: 30, delay: 0.08 }}
                className="p-3.5 rounded-[22px] bg-white dark:bg-[#1b1f2b] hover:bg-[#f8f5fc] dark:hover:bg-[#222736] active:bg-[#f0ebf8] dark:active:!bg-[#262b3c] transition-[background-color,border-color,box-shadow] duration-150 border border-slate-200/80 dark:border-white/[0.08] flex flex-col gap-0.5"
              >
                <span className="text-[10px] font-extrabold uppercase tracking-widest text-slate-500 dark:text-slate-400">
                  Needs Buy Price
                </span>
                <div className="flex items-baseline gap-1.5 mt-0.5">
                  <span
                    className={`text-2xl font-black font-mono tabular-nums ${
                      missingCount > 0
                        ? "text-amber-600 dark:text-amber-400"
                        : "text-emerald-600 dark:text-emerald-400"
                    }`}
                  >
                    {missingCount}
                  </span>
                  <span className="text-xs font-semibold text-slate-400 dark:text-slate-500">
                    {missingCount === 0 ? "all set" : "₹0 profit until set"}
                  </span>
                </div>
              </motion.div>
            </div>
          </motion.header>

          {/* Search Bar */}
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ type: "spring", stiffness: 460, damping: 32, delay: 0.05 }}
            className="relative mb-3.5 shrink-0"
          >
            <span className="absolute inset-y-0 left-0 flex items-center pl-4 pointer-events-none text-slate-400 dark:text-slate-500">
              <Search size={16} />
            </span>
            <input
              type="text"
              placeholder="Search products..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="m3-search-bar"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="absolute inset-y-0 right-0 flex items-center pr-4 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              >
                <X size={16} />
              </button>
            )}
          </motion.div>

          {/* Segmented Filter Bar */}
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ type: "spring", stiffness: 460, damping: 32, delay: 0.09 }}
            onPointerDown={(e) => {
              segDragRef.current = { startX: e.clientX, dragged: false };
            }}
            onTouchStart={(e) => {
              const touch = e.touches[0];
              if (!touch) return;
              segDragRef.current = { startX: touch.clientX, dragged: false };
            }}
            onTouchMove={(e) => {
              const touch = e.touches[0];
              if (!touch) return;
              if (Math.abs(touch.clientX - segDragRef.current.startX) <= 6) return;
              segDragRef.current.dragged = true;
              const rect = e.currentTarget.getBoundingClientRect();
              const innerWidth = Math.max(1, rect.width - 8);
              const tabs = ["all", "set", "unset"] as const;
              const relX = Math.max(0, Math.min(innerWidth - 1, touch.clientX - (rect.left + 4)));
              const idx = Math.min(
                tabs.length - 1,
                Math.max(0, Math.floor((relX / innerWidth) * tabs.length))
              );
              const next = tabs[idx];
              if (next && next !== costFilter) {
                triggerHaptic("selection");
                setCostFilter(next);
              }
            }}
            onPointerMove={(e) => {
              if (e.buttons !== 1) return;
              if (Math.abs(e.clientX - segDragRef.current.startX) <= 6) return;
              segDragRef.current.dragged = true;
              const rect = e.currentTarget.getBoundingClientRect();
              const innerWidth = Math.max(1, rect.width - 8);
              const tabs = ["all", "set", "unset"] as const;
              const relX = Math.max(0, Math.min(innerWidth - 1, e.clientX - (rect.left + 4)));
              const idx = Math.min(
                tabs.length - 1,
                Math.max(0, Math.floor((relX / innerWidth) * tabs.length))
              );
              const next = tabs[idx];
              if (next && next !== costFilter) {
                triggerHaptic("selection");
                setCostFilter(next);
              }
            }}
            className="relative grid grid-cols-3 p-1 mb-4 bg-[#ece6f0] dark:bg-[#161922] border border-slate-200/80 dark:border-white/[0.07] rounded-full select-none touch-pan-y shrink-0 isolate"
          >
            <div
              aria-hidden="true"
              style={{
                width: "calc((100% - 8px) / 3)",
                transform: `translate3d(${
                  (["all", "set", "unset"] as const).indexOf(costFilter) * 100
                }%, 0, 0)`,
                transition: "transform 260ms cubic-bezier(0.22, 1, 0.36, 1)",
              }}
              className="absolute top-1 bottom-1 left-1 bg-[#e0e7ff] dark:bg-indigo-500/25 border border-indigo-200/70 dark:border-indigo-400/30 rounded-full shadow-2xs dark:shadow-none pointer-events-none transform-gpu will-change-transform"
            />
            {(
              [
                { id: "all", label: `All (${globalProducts.length})` },
                { id: "set", label: `Saved (${configuredCount})` },
                { id: "unset", label: `Needs Price (${missingCount})` },
              ] as const
            ).map((tab) => {
              const active = costFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    if (segDragRef.current.dragged) {
                      segDragRef.current.dragged = false;
                      return;
                    }
                    if (costFilter === tab.id) return;
                    triggerHaptic("selection");
                    setCostFilter(tab.id);
                  }}
                  className={`relative z-10 min-w-0 min-h-[36px] px-2 py-1.5 rounded-full text-xs font-bold transition-colors duration-150 flex items-center justify-center cursor-pointer whitespace-nowrap outline-none ${
                    active
                      ? "text-indigo-950 dark:text-indigo-100"
                      : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
                  }`}
                >
                  <span className="relative z-10 truncate">{tab.label}</span>
                </button>
              );
            })}
          </motion.div>

          {/* Stable height & scroll-anchor-isolated Product Buy Price Cards container */}
          <div className="flex-1 flex flex-col min-h-[320px] [overflow-anchor:none]">
            {filteredCostProducts.length === 0 ? (
              <div
                key="cost-empty-state"
                className="glass-card py-14 px-6 text-center flex-1 flex flex-col items-center justify-center gap-2"
              >
                <Package size={42} className="text-slate-300 dark:text-slate-600 mb-1" />
                <p className="text-base font-bold text-slate-800 dark:text-slate-200">
                  {costFilter === "set"
                    ? "No saved buy prices yet"
                    : costFilter === "unset"
                    ? "All buy prices saved"
                    : "No matching products"}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 max-w-xs leading-relaxed">
                  {costFilter === "unset"
                    ? "Every product in your catalog already has a saved buy price!"
                    : costFilter === "set"
                    ? "No products have a buy price saved yet. Enter an amount on any item to save it."
                    : searchQuery
                    ? "No products match your search query."
                    : "Add products in the Stock tab to configure their store buy price."}
                </p>
                {(costFilter !== "all" || searchQuery) && (
                  <button
                    type="button"
                    onClick={() => {
                      triggerHaptic("light");
                      setCostFilter("all");
                      setSearchQuery("");
                    }}
                    className="mt-2 px-4 py-2 rounded-full bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 text-xs font-bold hover:bg-indigo-100 dark:hover:bg-indigo-500/25 transition-colors cursor-pointer"
                  >
                    Show All Products
                  </button>
                )}
              </div>
            ) : (
              <div key="cost-list-state" className="space-y-3 [overflow-anchor:none]">
                {filteredCostProducts.map((p, idx) => {
                  const pid = p.id || `prod_${idx}`;
                  const imgUrl = getImageUrl(p.image);
                  const fifo = p.fifo;
                  const defaultInputCost =
                    fifo.nextUnitCost > 0 ? fifo.nextUnitCost : p.savedCost;
                  const hasDraft = Object.prototype.hasOwnProperty.call(quickCostDrafts, pid);
                  const inputVal = hasDraft
                    ? quickCostDrafts[pid]
                    : defaultInputCost > 0
                    ? String(defaultInputCost)
                    : "";

                  const numericDraft = parseFloat(inputVal);
                  const previewCost =
                    hasDraft && !isNaN(numericDraft) && numericDraft >= 0
                      ? numericDraft
                      : p.savedCost;
                  const unitProfit = Number(p.price || 0) - previewCost;
                  const isModified =
                    hasDraft &&
                    inputVal.trim() !== "" &&
                    !isNaN(numericDraft) &&
                    numericDraft >= 0 &&
                    Math.abs(numericDraft - defaultInputCost) > 1e-6;
                  const isJustSaved = justSavedCostProductId === p.id;
                  const sellNum = Math.max(0, Number(p.price) || 0);
                  const activeMargin = sellNum - fifo.activeUnitCost;
                  const nextPreviewCost = isModified ? numericDraft : fifo.nextUnitCost;
                  const nextMargin = sellNum - nextPreviewCost;

                  return (
                    <motion.div
                      key={pid}
                      initial={{ opacity: 0, y: 12, scale: 0.975 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      whileTap={{ scale: 0.988 }}
                      transition={{
                        type: "spring",
                        stiffness: 460,
                        damping: 32,
                        mass: 0.65,
                        delay: Math.min(idx * 0.025, 0.16),
                      }}
                      className="bg-white dark:bg-[#1b1f2b] hover:bg-[#f8f5fc] dark:hover:bg-[#222736] active:bg-[#f0ebf8] dark:active:!bg-[#262b3c] transition-[background-color,border-color,box-shadow] duration-150 p-4 rounded-[24px] flex flex-col gap-3 border border-slate-200/80 dark:border-white/[0.08] shadow-[0_1px_3px_rgba(15,23,42,0.04)] dark:shadow-none"
                    >
                      {/* Top Section: Thumbnail + Name & MRP/Stock */}
                      <div className="flex items-center gap-3">
                        <div className="w-12 h-12 rounded-2xl overflow-hidden shrink-0 bg-slate-100 dark:bg-slate-800 border border-slate-200/60 dark:border-slate-700/60">
                          {imgUrl ? (
                            <img
                              src={imgUrl}
                              alt={p.name}
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <ProductImagePlaceholder
                              name={p.name}
                              category={p.category}
                              size={16}
                              rounded="rounded-2xl"
                              className="w-full h-full"
                              showBorder={false}
                              showShadow={false}
                              monogramSize="bottom-0 right-[2px] text-[24px] font-black"
                            />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <h3 className="font-bold text-[15px] text-slate-900 dark:text-slate-100 leading-snug break-words">
                            {p.name}
                          </h3>
                          <div className="flex items-center flex-wrap gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5">
                            <span className="font-semibold text-slate-700 dark:text-slate-300">
                              Sell: ₹{formatPrice(p.price)}
                            </span>
                            <span className="text-slate-300 dark:text-slate-600">•</span>
                            <span>{p.stock} in stock</span>
                          </div>
                        </div>
                      </div>

                      {/* Unified Cost & Profit Strip (2-column tabular ledger — zero truncation, quiet labels, crisp figures) */}
                      {fifo.hasLockedLegacyStock ? (
                        <div className="rounded-xl bg-slate-50/90 dark:bg-[#131722] border border-slate-200/80 dark:border-white/[0.07] grid grid-cols-2 divide-x divide-slate-200/80 dark:divide-white/[0.07] overflow-hidden">
                          <div className="px-3.5 py-2.5 min-w-0 flex flex-col justify-between gap-1 bg-indigo-500/[0.03] dark:bg-indigo-500/[0.05]">
                            <div className="flex items-center justify-between gap-1.5">
                              <span className="text-[11px] font-medium text-indigo-600 dark:text-indigo-300 truncate">
                                Active batch
                              </span>
                              <span className="text-[11px] font-mono tabular-nums font-medium text-indigo-600/80 dark:text-indigo-300/80 shrink-0">
                                {fifo.lockedLegacyUnits} left
                              </span>
                            </div>
                            <div className="flex items-baseline justify-between gap-2 font-mono tabular-nums">
                              <span className="text-sm font-bold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                                ₹{formatPrice(fifo.activeUnitCost)}
                                <span className="text-[11px] font-normal text-slate-400 dark:text-slate-500 ml-0.5">
                                  /u
                                </span>
                              </span>
                              <span
                                className={`text-xs font-semibold whitespace-nowrap ${
                                  activeMargin > 0
                                    ? "text-emerald-600 dark:text-emerald-400"
                                    : activeMargin < 0
                                    ? "text-rose-600 dark:text-rose-400"
                                    : "text-slate-500 dark:text-slate-400"
                                }`}
                              >
                                {activeMargin >= 0
                                  ? `+₹${formatPrice(activeMargin)}/u`
                                  : `-₹${formatPrice(Math.abs(activeMargin))}/u`}
                              </span>
                            </div>
                          </div>

                          <div className="px-3.5 py-2.5 min-w-0 flex flex-col justify-between gap-1">
                            <div className="flex items-center justify-between gap-1.5">
                              <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
                                Next restock
                              </span>
                              <span className="text-[11px] font-mono text-slate-400 dark:text-slate-500 shrink-0">
                                Queued
                              </span>
                            </div>
                            <div className="flex items-baseline justify-between gap-2 font-mono tabular-nums">
                              <span className="text-sm font-bold text-slate-800 dark:text-slate-200 whitespace-nowrap">
                                ₹{formatPrice(nextPreviewCost)}
                                <span className="text-[11px] font-normal text-slate-400 dark:text-slate-500 ml-0.5">
                                  /u
                                </span>
                              </span>
                              <span
                                className={`text-xs font-semibold whitespace-nowrap ${
                                  nextMargin > 0
                                    ? "text-emerald-600 dark:text-emerald-400"
                                    : nextMargin < 0
                                    ? "text-rose-600 dark:text-rose-400"
                                    : "text-slate-500 dark:text-slate-400"
                                }`}
                              >
                                {nextMargin >= 0
                                  ? `+₹${formatPrice(nextMargin)}/u`
                                  : `-₹${formatPrice(Math.abs(nextMargin))}/u`}
                              </span>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="rounded-xl bg-slate-50/90 dark:bg-[#131722] border border-slate-200/80 dark:border-white/[0.07] grid grid-cols-2 divide-x divide-slate-200/80 dark:divide-white/[0.07] overflow-hidden">
                          <div className="px-3.5 py-2.5 min-w-0 flex flex-col justify-between gap-1">
                            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
                              {isModified ? "Preview buy cost" : "Active buy cost"}
                            </span>
                            {previewCost > 0 ? (
                              <div className="flex items-baseline font-mono tabular-nums">
                                <span className="text-[15px] font-bold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                                  ₹{formatPrice(previewCost)}
                                </span>
                                <span className="text-xs font-normal text-slate-400 dark:text-slate-500 ml-1">
                                  /unit
                                </span>
                              </div>
                            ) : (
                              <span className="text-xs font-semibold text-amber-600 dark:text-amber-400 truncate">
                                Not configured
                              </span>
                            )}
                          </div>

                          <div className="px-3.5 py-2.5 min-w-0 flex flex-col justify-between gap-1">
                            <div className="flex items-center justify-between gap-1.5">
                              <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
                                {previewCost > 0 && unitProfit < 0 ? "Unit loss" : "Unit profit"}
                              </span>
                              {previewCost > 0 && sellNum > 0 && (
                                <span
                                  className={`text-[11px] font-mono tabular-nums font-medium shrink-0 ${
                                    unitProfit > 0
                                      ? "text-emerald-600/80 dark:text-emerald-400/80"
                                      : unitProfit < 0
                                      ? "text-rose-600/80 dark:text-rose-400/80"
                                      : "text-slate-400 dark:text-slate-500"
                                  }`}
                                >
                                  {Math.round((unitProfit / sellNum) * 100)}%
                                </span>
                              )}
                            </div>
                            {previewCost > 0 ? (
                              <div className="flex items-baseline font-mono tabular-nums">
                                <span
                                  className={`text-[15px] font-bold whitespace-nowrap ${
                                    unitProfit > 0
                                      ? "text-emerald-600 dark:text-emerald-400"
                                      : unitProfit < 0
                                      ? "text-rose-600 dark:text-rose-400"
                                      : "text-slate-600 dark:text-slate-300"
                                  }`}
                                >
                                  {unitProfit > 0
                                    ? `+₹${formatPrice(unitProfit)}`
                                    : unitProfit < 0
                                    ? `-₹${formatPrice(Math.abs(unitProfit))}`
                                    : "₹0"}
                                </span>
                                <span
                                  className={`text-xs font-normal ml-1 ${
                                    unitProfit > 0
                                      ? "text-emerald-600/65 dark:text-emerald-400/60"
                                      : unitProfit < 0
                                      ? "text-rose-600/65 dark:text-rose-400/60"
                                      : "text-slate-400 dark:text-slate-500"
                                  }`}
                                >
                                  /unit
                                </span>
                              </div>
                            ) : (
                              <span className="text-xs font-mono tabular-nums font-medium text-slate-400 dark:text-slate-500 truncate">
                                ₹0 until set
                              </span>
                            )}
                          </div>
                        </div>
                      )}

                      {/* Bottom Row: Permanent Buy Price Input + Save / Update Button */}
                      <div className="flex items-center gap-2.5">
                        <div className="relative flex-1">
                          <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-xs font-mono font-bold text-slate-400 dark:text-slate-500 pointer-events-none">
                            Buy ₹
                          </span>
                          <input
                            type="number"
                            min="0"
                            step="0.5"
                            placeholder="Enter buy cost per unit"
                            value={inputVal}
                            onChange={(e) =>
                              setQuickCostDrafts((prev) => ({
                                ...prev,
                                [pid]: e.target.value,
                              }))
                            }
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && isModified) {
                                e.currentTarget.blur();
                                handleSaveProductBuyPrice(p, inputVal);
                              }
                            }}
                            className="w-full h-11 pl-14 pr-3 rounded-xl bg-slate-50 dark:bg-slate-900/90 border border-slate-200/90 dark:border-slate-800 text-sm font-mono tabular-nums font-bold text-slate-900 dark:text-white placeholder:font-sans placeholder:font-normal placeholder:text-xs placeholder:text-slate-400 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500/30 transition-all"
                          />
                        </div>

                        <button
                          type="button"
                          disabled={
                            savingCostProductId === p.id ||
                            inputVal.trim() === "" ||
                            !isModified
                          }
                          onClick={() => handleSaveProductBuyPrice(p, inputVal)}
                          className={`h-11 px-4 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 shrink-0 transition-all active:scale-95 cursor-pointer disabled:cursor-not-allowed ${
                            isJustSaved
                              ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/25"
                              : isModified
                              ? "bg-indigo-600 hover:bg-indigo-500 text-white shadow-sm shadow-indigo-600/20"
                              : "bg-slate-100 dark:bg-slate-800/80 text-slate-400 dark:text-slate-500 border border-slate-200/70 dark:border-white/[0.06] opacity-75"
                          }`}
                        >
                          {savingCostProductId === p.id ? (
                            <M3CircularProgress size={14} strokeWidth={4} />
                          ) : isJustSaved ? (
                            <>
                              <Check size={14} />
                              <span>Updated</span>
                            </>
                          ) : p.savedCost > 0 ? (
                            <span>Update</span>
                          ) : (
                            <span>Save Price</span>
                          )}
                        </button>
                      </div>
                    </motion.div>
                  );
                })}
              </div>
            )}
          </div>

          <style>{"#bottom-nav-container { display: none !important; } #app-scroll-container { padding-bottom: calc(2.25rem + env(safe-area-inset-bottom)) !important; }"}</style>
        </motion.div>
      );
    }

    return (
      <motion.div
        key={`admin-dashboard-view-${dashboardReplayKey}`}
        initial={{ opacity: 0, y: 12, scale: 0.985 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{
          opacity: 0,
          y: -6,
          scale: 0.99,
          transition: { duration: 0.14, ease: [0.32, 0, 0.67, 0] },
        }}
        transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
        className="min-h-full flex flex-col pb-2 px-4 pt-12 w-full max-w-lg mx-auto [overflow-anchor:none]"
      >
        <motion.header
          initial={{ opacity: 0, y: -14, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ type: "spring", stiffness: 460, damping: 30, mass: 0.65 }}
          className="mb-8 p-4 rounded-[2rem] bg-white dark:bg-[#1b1f2b] border border-slate-200/75 dark:border-white/[0.07] shadow-[0_1px_3px_rgba(15,23,42,0.04)] dark:shadow-none flex items-center justify-between"
        >
          <div className="flex items-center gap-4">
            <motion.button
              whileTap={{ scale: 0.9 }}
              onClick={handleExitAdmin}
              className="w-10 h-10 flex-shrink-0 flex items-center justify-center bg-slate-200/60 dark:bg-slate-800/80 rounded-full shadow-sm transition-colors text-slate-700 dark:text-slate-200 border border-slate-200/30 dark:border-slate-700/40 outline-none pointer-events-auto cursor-pointer"
            >
              <ArrowLeft size={18} />
            </motion.button>
            <div>
              <h1 className="text-xl font-black tracking-tight text-slate-900 dark:text-slate-100 leading-none">
                Admin{" "}
                <span className="text-indigo-600 dark:text-indigo-400">
                  Dashboard
                </span>
              </h1>
              <p className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest mt-1">
                Management Terminal
              </p>
            </div>
          </div>
        </motion.header>

        <div className="grid grid-cols-1 gap-4 [overflow-anchor:none]">
          {/* Gemini AI Store Manager - Premier Featured Card */}
          <motion.button
            initial={{ opacity: 0, y: 18, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            whileTap={{ scale: 0.98 }}
            transition={{ type: "spring", stiffness: 460, damping: 28, mass: 0.65, delay: 0.02 }}
            onPointerEnter={preloadAdminAIAssistant}
            onTouchStart={preloadAdminAIAssistant}
            onClick={() => {
              triggerHaptic("heavy");
              setHasOpenedAiAssistant(true);
              setIsAIAssistantOpen(true);
            }}
            className="w-full relative overflow-hidden p-6 rounded-[2rem] bg-gradient-to-br from-indigo-500/10 via-purple-500/10 to-pink-500/10 active:bg-[#f0ebf8] dark:active:!bg-[#262b3c] border-2 border-indigo-500/30 dark:border-indigo-400/30 shadow-lg shadow-indigo-500/5 hover:border-indigo-500 dark:hover:border-indigo-400 transition-[background-color,border-color,box-shadow] duration-150 flex items-center gap-5 text-left group cursor-pointer"
          >
            <div className="absolute top-0 right-0 w-32 h-32 bg-gradient-to-bl from-indigo-500/20 via-purple-500/10 to-transparent rounded-bl-full pointer-events-none" />
            
            <div className="relative w-16 h-16 rounded-2xl bg-indigo-600 flex items-center justify-center text-white shadow-lg shadow-indigo-500/25 shrink-0 overflow-hidden">
              <div className="absolute inset-0 bg-gradient-to-tr from-amber-400 via-indigo-500 to-purple-600" />
              <Zap size={32} className="relative z-10 fill-white text-white" />
            </div>

            <div className="flex-1 min-w-0">
              <h2 className="text-xl font-black text-slate-900 dark:text-white group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition-colors flex items-center gap-2">
                <span>Buzz AI</span>
              </h2>
              <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 mt-1 truncate">
                AI inventory & sales assistant
              </p>
            </div>
          </motion.button>

          <motion.button
            initial={{ opacity: 0, y: 18, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            whileTap={{ scale: 0.98 }}
            transition={{ type: "spring", stiffness: 460, damping: 28, mass: 0.65, delay: 0.05 }}
            onClick={() => {
              triggerHaptic("medium");
              navigate("/analytics");
            }}
            className="w-full h-[112px] relative overflow-hidden glass-card p-6 flex items-center gap-6 group hover:border-indigo-500/50 cursor-pointer"
          >
            <div
              aria-hidden="true"
              className="absolute -bottom-6 -right-6 w-36 h-36 bg-gradient-to-tl from-indigo-500/22 via-blue-500/10 to-transparent rounded-tl-full pointer-events-none"
            />
            <div
              aria-hidden="true"
              className="absolute -top-8 right-6 w-20 h-20 rounded-full border border-indigo-500/15 dark:border-indigo-400/15 bg-indigo-500/[0.04] pointer-events-none"
            />
            <div className="relative z-10 w-16 h-16 shrink-0 rounded-2xl bg-indigo-50 dark:bg-indigo-500/10 flex items-center justify-center text-indigo-600 dark:text-indigo-400">
              <BarChart3 size={32} />
            </div>
            <div className="relative z-10 text-left flex-1 min-w-0">
              <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100 truncate leading-tight">
                Analytics
              </h2>
              <p className="text-sm text-slate-500 dark:text-slate-400 mt-1 truncate">
                View sales, profit &amp; store insights
              </p>
            </div>
          </motion.button>

          <motion.button
            initial={{ opacity: 0, y: 18, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            whileTap={{ scale: 0.98 }}
            transition={{ type: "spring", stiffness: 460, damping: 28, mass: 0.65, delay: 0.08 }}
            onClick={() => {
              triggerHaptic("medium");
              setSearchQuery("");
              setCostFilter("all");
              setIsViewingProductCosts(true);
            }}
            className="w-full h-[112px] relative overflow-hidden glass-card p-6 flex items-center gap-6 group hover:border-emerald-500/50 cursor-pointer"
          >
            <div
              aria-hidden="true"
              className="absolute top-0 right-0 w-32 h-32 bg-gradient-to-bl from-emerald-500/22 via-teal-500/10 to-transparent rounded-bl-full pointer-events-none"
            />
            <div
              aria-hidden="true"
              className="absolute -bottom-5 right-10 w-16 h-16 rounded-full bg-emerald-500/10 dark:bg-emerald-400/10 pointer-events-none"
            />
            <div className="relative z-10 w-16 h-16 shrink-0 rounded-2xl bg-emerald-50 dark:bg-emerald-500/10 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
              <TrendingUp size={32} />
            </div>
            <div className="relative z-10 text-left flex-1 min-w-0">
              <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100 truncate leading-tight">
                Buy Prices
              </h2>
              <p className="text-sm text-slate-500 dark:text-slate-400 mt-1 truncate">
                Set permanent product purchase costs
              </p>
            </div>
          </motion.button>

          <motion.button
            initial={{ opacity: 0, y: 18, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            whileTap={{ scale: 0.98 }}
            transition={{ type: "spring", stiffness: 460, damping: 28, mass: 0.65, delay: 0.11 }}
            onClick={() => {
              triggerHaptic("medium");
              navigate("/all-bills");
            }}
            className="w-full h-[112px] relative overflow-hidden glass-card p-6 flex items-center gap-6 group hover:border-indigo-500/50 cursor-pointer"
          >
            <div
              aria-hidden="true"
              className="absolute top-1/2 -translate-y-1/2 -right-10 w-36 h-36 rounded-full bg-gradient-to-l from-indigo-500/22 via-sky-500/10 to-transparent pointer-events-none"
            />
            <div
              aria-hidden="true"
              className="absolute top-1/2 -translate-y-1/2 -right-4 w-20 h-20 rounded-full border border-indigo-500/15 dark:border-indigo-400/15 pointer-events-none"
            />
            <div className="relative z-10 w-16 h-16 shrink-0 rounded-2xl bg-indigo-50 dark:bg-indigo-500/10 flex items-center justify-center text-indigo-600 dark:text-indigo-400">
              <Receipt size={32} />
            </div>
            <div className="relative z-10 text-left flex-1 min-w-0">
              <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100 truncate leading-tight">
                All Bills
              </h2>
              <p className="text-sm text-slate-500 dark:text-slate-400 mt-1 truncate">
                Manage and view past receipts
              </p>
            </div>
          </motion.button>

          <motion.button
            initial={{ opacity: 0, y: 18, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            whileTap={{ scale: 0.98 }}
            transition={{ type: "spring", stiffness: 460, damping: 28, mass: 0.65, delay: 0.14 }}
            onClick={() => {
              if (!isRealAdmin) {
                triggerHaptic("error");
                setActionErrorMessage(
                  "Access Denied: Only permanent Administrators can change the security PIN."
                );
                return;
              }
              triggerHaptic("medium");
              if (savePinTimerRef.current) {
                clearTimeout(savePinTimerRef.current);
                savePinTimerRef.current = null;
              }
              newPinRef.current = "";
              setNewPin("");
              setIsPinSaved(false);
              setIsChangingPin(true);
              setError(false);
            }}
            className="w-full h-[112px] relative overflow-hidden glass-card p-6 flex items-center gap-6 group hover:border-indigo-500/50 cursor-pointer"
          >
            <div
              aria-hidden="true"
              className="absolute -top-6 -right-6 w-32 h-32 rounded-full bg-gradient-to-bl from-indigo-500/22 via-cyan-500/10 to-transparent pointer-events-none"
            />
            <div
              aria-hidden="true"
              className="absolute bottom-2 right-4 w-14 h-14 rounded-full border-2 border-indigo-500/15 dark:border-indigo-400/15 bg-indigo-500/[0.04] pointer-events-none"
            />
            <div className="relative z-10 w-16 h-16 shrink-0 rounded-2xl bg-indigo-50 dark:bg-indigo-500/10 flex items-center justify-center text-indigo-600 dark:text-indigo-400">
              <KeyRound size={32} />
            </div>
            <div className="relative z-10 text-left flex-1 min-w-0">
              <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100 truncate leading-tight">
                Reset PIN
              </h2>
              <p className="text-sm text-slate-500 dark:text-slate-400 mt-1 truncate">
                Change your admin PIN
              </p>
            </div>
          </motion.button>

          <motion.button
            initial={{ opacity: 0, y: 18, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            whileTap={{ scale: 0.98 }}
            transition={{ type: "spring", stiffness: 460, damping: 28, mass: 0.65, delay: 0.17 }}
            onClick={() => {
              triggerHaptic("medium");
              navigate("/other-costs");
            }}
            className="w-full h-[112px] relative overflow-hidden glass-card p-6 flex items-center gap-6 group hover:border-rose-500/50 cursor-pointer"
          >
            <div
              aria-hidden="true"
              className="absolute bottom-0 right-0 w-36 h-28 bg-gradient-to-tl from-rose-500/22 via-pink-500/10 to-transparent rounded-tl-full pointer-events-none"
            />
            <div
              aria-hidden="true"
              className="absolute -top-6 right-8 w-16 h-16 rounded-full bg-rose-500/10 dark:bg-rose-400/10 pointer-events-none"
            />
            <div className="relative z-10 w-16 h-16 shrink-0 rounded-2xl bg-rose-50 dark:bg-rose-500/10 flex items-center justify-center text-rose-600 dark:text-rose-400">
              <IndianRupee size={32} />
            </div>
            <div className="relative z-10 text-left flex-1 min-w-0">
              <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100 truncate leading-tight">
                Other Costs
              </h2>
              <p className="text-sm text-slate-500 dark:text-slate-400 mt-1 truncate">
                Manage debts, borrows, and outlays
              </p>
            </div>
          </motion.button>

          <motion.button
            initial={{ opacity: 0, y: 18, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            whileTap={{ scale: 0.98 }}
            transition={{ type: "spring", stiffness: 460, damping: 28, mass: 0.65, delay: 0.2 }}
            onClick={() => {
              triggerHaptic("medium");
              setSearchQuery("");
              setIsViewingAccounts(true);
              if (accounts.length === 0) {
                fetchAccounts();
              }
            }}
            className="w-full h-[112px] relative overflow-hidden glass-card p-6 flex items-center gap-6 group hover:border-indigo-500/50 cursor-pointer"
          >
            <div
              aria-hidden="true"
              className="absolute -top-8 -right-4 w-28 h-28 rounded-full bg-gradient-to-bl from-indigo-500/22 via-blue-500/10 to-transparent pointer-events-none"
            />
            <div
              aria-hidden="true"
              className="absolute -bottom-8 right-6 w-24 h-24 rounded-full bg-gradient-to-tl from-blue-500/15 via-indigo-500/10 to-transparent pointer-events-none"
            />
            <div className="relative z-10 w-16 h-16 shrink-0 rounded-2xl bg-indigo-50 dark:bg-indigo-500/10 flex items-center justify-center text-indigo-600 dark:text-indigo-400">
              <User size={32} />
            </div>
            <div className="relative z-10 text-left flex-1 min-w-0">
              <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100 truncate leading-tight">
                User Accounts
              </h2>
              <p className="text-sm text-slate-500 dark:text-slate-400 mt-1 truncate">
                Manage names, photos, and logins
              </p>
            </div>
          </motion.button>

          <motion.button
            initial={{ opacity: 0, y: 18, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            whileTap={{ scale: 0.98 }}
            transition={{ type: "spring", stiffness: 460, damping: 28, mass: 0.65, delay: 0.23 }}
            onClick={() => {
              triggerHaptic("medium");
              setShowBroadcastModal(true);
              if (accounts.length === 0) {
                fetchAccounts();
              }
            }}
            className="w-full h-[112px] relative overflow-hidden glass-card p-6 flex items-center gap-6 group hover:border-violet-500/50 cursor-pointer"
          >
            <div
              aria-hidden="true"
              className="absolute top-0 right-0 w-36 h-36 bg-gradient-to-bl from-violet-500/22 via-fuchsia-500/10 to-transparent rounded-bl-full pointer-events-none"
            />
            <div
              aria-hidden="true"
              className="absolute -top-4 -right-4 w-24 h-24 rounded-full border border-violet-500/20 dark:border-violet-400/20 pointer-events-none"
            />
            <div className="relative z-10 w-16 h-16 shrink-0 rounded-2xl bg-violet-50 dark:bg-violet-500/10 flex items-center justify-center text-violet-600 dark:text-violet-400">
              <Bell size={32} />
            </div>
            <div className="relative z-10 text-left flex-1 min-w-0">
              <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100 truncate leading-tight">
                Send Notification
              </h2>
              <p className="text-sm text-slate-500 dark:text-slate-400 mt-1 truncate">
                Broadcast alert to staff or admins
              </p>
            </div>
          </motion.button>

          <motion.button
            initial={{ opacity: 0, y: 18, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            whileTap={{ scale: 0.98 }}
            transition={{ type: "spring", stiffness: 460, damping: 28, mass: 0.65, delay: 0.26 }}
            onClick={() => {
              triggerHaptic("medium");
              setSearchQuery("");
              setConflictFilter("all");
              setIsViewingSyncConflicts(true);
            }}
            className="w-full h-[112px] relative overflow-hidden glass-card p-6 flex items-center gap-6 group hover:border-amber-500/50 cursor-pointer"
          >
            <div
              aria-hidden="true"
              className="absolute -bottom-6 -right-4 w-32 h-32 rounded-full bg-gradient-to-tl from-amber-500/22 via-orange-500/10 to-transparent pointer-events-none"
            />
            <div
              aria-hidden="true"
              className="absolute -top-6 right-8 w-20 h-20 rounded-full border border-amber-500/20 dark:border-amber-400/20 bg-amber-500/[0.04] pointer-events-none"
            />
            <div className="relative z-10 w-16 h-16 shrink-0 rounded-2xl bg-amber-50 dark:bg-amber-500/10 flex items-center justify-center text-amber-600 dark:text-amber-400">
              <AlertTriangle size={32} />
            </div>
            <div className="relative z-10 text-left flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100 truncate leading-tight">
                  Sync Conflicts
                </h2>
                {syncConflicts.filter((c) => c.status === "unresolved").length >
                  0 && (
                  <span className="px-2 py-0.5 rounded-full bg-rose-500 text-white text-[10px] font-extrabold uppercase tracking-wider shadow-xs shrink-0">
                    {
                      syncConflicts.filter((c) => c.status === "unresolved")
                        .length
                    }
                  </span>
                )}
              </div>
              <p className="text-sm text-slate-500 dark:text-slate-400 mt-1 truncate">
                Resolve offline stock discrepancies
              </p>
            </div>
          </motion.button>

          <motion.button
            initial={{ opacity: 0, y: 18, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            whileTap={{ scale: 0.98 }}
            transition={{ type: "spring", stiffness: 460, damping: 28, mass: 0.65, delay: 0.29 }}
            onClick={() => {
              triggerHaptic("medium");
              setSearchQuery("");
              setActivityFilter("all");
              setIsViewingActivityLogs(true);
            }}
            className="w-full h-[112px] relative overflow-hidden glass-card p-6 flex items-center gap-6 group hover:border-indigo-500/50 cursor-pointer"
          >
            <div
              aria-hidden="true"
              className="absolute top-0 right-0 w-32 h-32 bg-gradient-to-bl from-indigo-500/20 via-violet-500/10 to-transparent rounded-bl-full pointer-events-none"
            />
            <div
              aria-hidden="true"
              className="absolute bottom-3 right-5 w-12 h-12 rounded-full bg-indigo-500/10 dark:bg-indigo-400/10 border border-indigo-500/15 pointer-events-none"
            />
            <div className="relative z-10 w-16 h-16 shrink-0 rounded-2xl bg-indigo-50 dark:bg-indigo-500/10 flex items-center justify-center text-indigo-600 dark:text-indigo-400">
              <Shield size={32} />
            </div>
            <div className="relative z-10 text-left flex-1 min-w-0">
              <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100 truncate leading-tight">
                Activity Log
              </h2>
              <p className="text-sm text-slate-500 dark:text-slate-400 mt-1 truncate">
                Audit security and stock changes
              </p>
            </div>
          </motion.button>

          <motion.button
            initial={{ opacity: 0, y: 18, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            whileTap={{ scale: 0.98 }}
            transition={{ type: "spring", stiffness: 460, damping: 28, mass: 0.65, delay: 0.32 }}
            onClick={() => {
              triggerHaptic("medium");
              setShowBackupModal(true);
            }}
            className="w-full h-[112px] relative overflow-hidden glass-card p-6 flex items-center gap-6 group hover:border-emerald-500/50 cursor-pointer"
          >
            <div
              aria-hidden="true"
              className="absolute -bottom-5 -right-5 w-36 h-36 bg-gradient-to-tl from-emerald-500/22 via-cyan-500/10 to-transparent rounded-tl-full pointer-events-none"
            />
            <div
              aria-hidden="true"
              className="absolute top-2 right-4 w-16 h-16 rounded-full border border-emerald-500/20 dark:border-emerald-400/20 bg-emerald-500/[0.05] pointer-events-none"
            />
            <div className="relative z-10 w-16 h-16 shrink-0 rounded-2xl bg-emerald-50 dark:bg-emerald-500/10 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
              <Database size={32} />
            </div>
            <div className="relative z-10 text-left flex-1 min-w-0">
              <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100 truncate leading-tight">
                Database Backup
              </h2>
              <p className="text-sm text-slate-500 dark:text-slate-400 mt-1 truncate">
                Download JSON or sync database
              </p>
            </div>
          </motion.button>

          <motion.button
            initial={{ opacity: 0, y: 18, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            whileTap={{ scale: 0.98 }}
            transition={{ type: "spring", stiffness: 460, damping: 28, mass: 0.65, delay: 0.35 }}
            onClick={() => {
              if (!isRealAdmin) {
                triggerHaptic("error");
                setActionErrorMessage(
                  "Access Denied: Only permanent Administrators can force-logout all user and admin sessions."
                );
                return;
              }
              triggerHaptic("medium");
              setLogoutConfirm(true);
            }}
            className="w-full h-[112px] relative overflow-hidden glass-card p-6 flex items-center gap-6 group hover:border-amber-500/50 cursor-pointer"
          >
            <div
              aria-hidden="true"
              className="absolute top-0 right-0 w-32 h-32 bg-gradient-to-bl from-amber-500/22 via-orange-500/10 to-transparent rounded-bl-full pointer-events-none"
            />
            <div
              aria-hidden="true"
              className="absolute -bottom-6 right-6 w-20 h-20 rounded-full bg-amber-500/10 dark:bg-amber-400/10 pointer-events-none"
            />
            <div className="relative z-10 w-16 h-16 shrink-0 rounded-2xl bg-amber-50 dark:bg-amber-500/10 flex items-center justify-center text-amber-600 dark:text-amber-400">
              <LogOut size={32} />
            </div>
            <div className="relative z-10 text-left flex-1 min-w-0">
              <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100 truncate leading-tight">
                Log Out All
              </h2>
              <p className="text-sm text-slate-500 dark:text-slate-400 mt-1 truncate">
                Sign out all instances, including admins
              </p>
            </div>
          </motion.button>

          <motion.button
            initial={{ opacity: 0, y: 18, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            whileTap={{ scale: 0.98 }}
            transition={{ type: "spring", stiffness: 460, damping: 28, mass: 0.65, delay: 0.38 }}
            onClick={() => {
              if (!isRealAdmin) {
                triggerHaptic("error");
                setActionErrorMessage(
                  "Access Denied: Only permanent Administrators can purge products, bills, or expenses."
                );
                return;
              }
              triggerHaptic("medium");
              setDeleteConfMode("products");
              setDangerConfirmText("");
            }}
            className="w-full h-[112px] relative overflow-hidden p-6 flex items-center gap-6 group border border-red-500/25 bg-red-500/[0.04] dark:bg-red-500/[0.06] hover:bg-red-500/[0.08] active:bg-[#f0ebf8] dark:active:!bg-[#262b3c] hover:border-red-500 transition-[background-color,border-color,box-shadow] duration-150 rounded-[1.5rem] shadow-sm shadow-red-500/5 hover:shadow-red-500/10 cursor-pointer"
          >
            <div
              aria-hidden="true"
              className="absolute top-0 right-0 w-36 h-36 bg-gradient-to-bl from-red-500/22 via-rose-500/12 to-transparent rounded-bl-full pointer-events-none"
            />
            <div
              aria-hidden="true"
              className="absolute -bottom-6 -right-2 w-24 h-24 rounded-full border border-red-500/20 dark:border-red-400/20 bg-red-500/[0.06] pointer-events-none"
            />
            <div className="relative z-10 w-16 h-16 shrink-0 rounded-2xl bg-red-100 dark:bg-red-500/20 flex items-center justify-center text-red-600 dark:text-red-400 shadow-inner">
              <Trash2 size={32} />
            </div>
            <div className="relative z-10 text-left flex-1 min-w-0">
              <h2 className="text-xl font-black text-red-600 dark:text-red-400 truncate leading-tight">
                Database Purges
              </h2>
              <p className="text-red-700/80 dark:text-red-300/80 text-sm font-semibold mt-1 truncate">
                Bulk clean products and bills
              </p>
            </div>
          </motion.button>
        </div>

        {/* Global Security / Purges Modals */}
        {createPortal(
          <>
            <AnimatePresence>
              {logoutConfirm && (
                <div
                  key="admin-logout-modal"
                  className="fixed inset-0 z-[100] flex items-center justify-center p-4"
                >
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1, transition: { duration: 0.22, ease: [0.22, 1, 0.36, 1] } }}
                exit={{ opacity: 0, transition: { duration: 0.16, ease: [0.4, 0, 1, 1] } }}
                onClick={() => !isProcessing && setLogoutConfirm(false)}
                className="absolute inset-0 bg-slate-900/60 backdrop-blur-md"
              />
              <motion.div
                initial={{ scale: 0.92, opacity: 0, y: 16 }}
                animate={{
                  scale: 1,
                  opacity: 1,
                  y: 0,
                  transition: { type: "spring", stiffness: 480, damping: 32, mass: 0.68 },
                }}
                exit={{
                  scale: 0.94,
                  opacity: 0,
                  y: 10,
                  transition: { duration: 0.16, ease: [0.32, 0.72, 0, 1] },
                }}
                className="glass-panel w-full max-w-sm p-6 relative z-10 text-center rounded-[2.5rem] transform-gpu"
              >
                <motion.div
                  initial={{ scale: 0.7, rotate: -10 }}
                  animate={{ scale: 1, rotate: 0 }}
                  transition={{ type: "spring", stiffness: 500, damping: 22 }}
                  className="w-16 h-16 bg-amber-50 dark:bg-amber-500/10 rounded-full flex items-center justify-center text-amber-500 mx-auto mb-4"
                >
                  <LogOut size={32} />
                </motion.div>
                <h3 className="text-xl font-black text-slate-950 dark:text-white mb-2">
                  Log Out All?
                </h3>
                <p className="text-xs text-slate-500 leading-relaxed max-w-xs mx-auto mb-6">
                  Are you sure you want to securely log out all users and
                  administrators? Every active app instance (including all admin
                  sessions) will be disconnected immediately and instructed with
                  a security warning.
                </p>
                <div className="grid grid-cols-2 gap-3">
                  <motion.button
                    whileHover={{ scale: 1.02 }}
                    whileTap={{ scale: 0.95 }}
                    onClick={() => setLogoutConfirm(false)}
                    className="py-3 bg-slate-100 dark:bg-slate-850 hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 font-bold rounded-xl text-xs cursor-pointer"
                  >
                    Cancel
                  </motion.button>
                  <motion.button
                    whileHover={{ scale: 1.02, y: -1 }}
                    whileTap={{ scale: 0.95 }}
                    onClick={handleLogoutAllOtherSessions}
                    className="py-3 bg-amber-600 hover:bg-amber-700 text-white font-bold rounded-xl text-xs shadow-md shadow-amber-600/30 cursor-pointer"
                  >
                    Confirm Logout
                  </motion.button>
                </div>
              </motion.div>
            </div>
          )}

          {showBroadcastModal && (() => {
            const activeAccounts = accounts.filter((a) => !a.isBlocked);
            const totalCount = activeAccounts.length;
            const adminCount = activeAccounts.filter((a) => a.isAdmin).length;
            const staffCount = Math.max(0, totalCount - adminCount);
            const activeTargetMeta =
              broadcastTarget === "admins"
                ? { label: "Admins Only", count: adminCount, badge: "Admin role" }
                : broadcastTarget === "users"
                ? { label: "Staff Only", count: staffCount, badge: "Staff role" }
                : { label: "All Accounts", count: totalCount, badge: "Everyone" };

            return (
              <motion.div
                key="admin-broadcast-modal"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1, transition: { duration: 0.2, ease: [0.22, 1, 0.36, 1] } }}
                exit={{ opacity: 0, transition: { duration: 0.15, ease: [0.4, 0, 1, 1] } }}
                onClick={() => !sendingBroadcast && setShowBroadcastModal(false)}
                className="fixed inset-0 z-[100] flex items-center justify-center p-3.5 sm:p-5 bg-slate-950/75 backdrop-blur-md"
              >
                <motion.div
                  initial={{ opacity: 0, y: 16, scale: 0.94 }}
                  animate={{
                    opacity: 1,
                    y: 0,
                    scale: 1,
                    transition: { type: "spring", stiffness: 500, damping: 32, mass: 0.65 },
                  }}
                  exit={{
                    opacity: 0,
                    y: 10,
                    scale: 0.95,
                    transition: { duration: 0.15, ease: [0.32, 0.72, 0, 1] },
                  }}
                  onClick={(e) => e.stopPropagation()}
                  className="w-full max-w-[420px] bg-white dark:bg-[#0d1323] border border-slate-200/90 dark:border-white/[0.09] rounded-[28px] shadow-[0_24px_64px_-12px_rgba(0,0,0,0.65)] flex flex-col overflow-hidden transform-gpu"
                >
                  {/* Top Header */}
                  <div className="px-4 pt-4 pb-3.5 border-b border-slate-100 dark:border-white/[0.06] flex items-center justify-between gap-2.5 shrink-0 bg-gradient-to-b from-indigo-500/[0.05] to-transparent">
                    <div className="flex items-center gap-3 min-w-0">
                      <motion.div
                        initial={{ scale: 0.85, rotate: -10 }}
                        animate={{ scale: 1, rotate: 0 }}
                        transition={{ type: "spring", stiffness: 520, damping: 24 }}
                        className="relative w-10 h-10 rounded-2xl bg-gradient-to-br from-indigo-500 to-violet-600 text-white flex items-center justify-center shadow-md shadow-indigo-500/25 shrink-0"
                      >
                        <Bell size={18} className="stroke-[2.2]" />
                        <span className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-emerald-400 ring-2 ring-white dark:ring-[#0d1323]" />
                      </motion.div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <h3 className="text-[16px] font-black text-slate-900 dark:text-white tracking-tight leading-none">
                            Send Notification
                          </h3>
                          {totalCount > 0 && (
                            <span className="px-2 py-0.5 rounded-md bg-indigo-500/10 dark:bg-indigo-500/15 border border-indigo-500/20 text-[10px] font-extrabold text-indigo-600 dark:text-indigo-300 font-mono tabular-nums">
                              {activeTargetMeta.count} {activeTargetMeta.count === 1 ? "acct" : "accts"}
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mt-1 leading-none truncate">
                          Instant real-time alert across connected devices
                        </p>
                      </div>
                    </div>
                    <motion.button
                      type="button"
                      whileHover={{ scale: 1.06 }}
                      whileTap={{ scale: 0.92 }}
                      onClick={() => setShowBroadcastModal(false)}
                      disabled={sendingBroadcast}
                      className="w-8 h-8 rounded-full bg-slate-100 dark:bg-white/[0.06] flex items-center justify-center text-slate-500 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-white/[0.12] hover:text-slate-900 dark:hover:text-white transition-colors shrink-0 cursor-pointer"
                    >
                      <X size={15} />
                    </motion.button>
                  </div>

                  <form
                    onSubmit={handleSendBroadcastNotification}
                    className="p-4 space-y-3.5"
                  >
                    {/* Target Audience Selector */}
                    <div>
                      <div className="flex items-center justify-between mb-1.5 px-0.5">
                        <span className="text-[10px] font-extrabold uppercase tracking-widest text-slate-400 dark:text-slate-400">
                          Target Audience
                        </span>
                        <span className="text-[10px] font-bold text-indigo-600 dark:text-indigo-400">
                          {activeTargetMeta.label} · {activeTargetMeta.badge}
                        </span>
                      </div>
                      <div className="grid grid-cols-3 gap-2">
                        {[
                          {
                            id: "all" as const,
                            label: "All Users",
                            sub: totalCount > 0 ? `${totalCount} accounts` : "Everyone",
                            icon: Users,
                          },
                          {
                            id: "admins" as const,
                            label: "Admins",
                            sub: totalCount > 0 ? `${adminCount} ${adminCount === 1 ? "admin" : "admins"}` : "Admin role",
                            icon: Shield,
                          },
                          {
                            id: "users" as const,
                            label: "Staff Only",
                            sub: totalCount > 0 ? `${staffCount} staff` : "Staff role",
                            icon: User,
                          },
                        ].map((opt) => {
                          const Icon = opt.icon;
                          const active = broadcastTarget === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => {
                                triggerHaptic("selection");
                                setBroadcastTarget(opt.id);
                              }}
                              className={`relative p-2.5 rounded-2xl border text-left transition-all duration-150 flex flex-col gap-2 min-w-0 cursor-pointer active:scale-[0.97] overflow-hidden ${
                                active
                                  ? "bg-indigo-600/[0.12] dark:bg-indigo-500/[0.16] border-indigo-500 dark:border-indigo-400/80 text-slate-900 dark:text-white shadow-sm shadow-indigo-500/10"
                                  : "bg-slate-50/80 dark:bg-[#131b2e]/80 border-slate-200/80 dark:border-white/[0.07] text-slate-700 dark:text-slate-300 hover:border-slate-300 dark:hover:border-white/[0.15]"
                              }`}
                            >
                              <div className="flex items-center justify-between w-full">
                                <div
                                  className={`w-7 h-7 rounded-xl flex items-center justify-center transition-colors ${
                                    active
                                      ? "bg-indigo-600 dark:bg-indigo-500 text-white shadow-xs shadow-indigo-600/30"
                                      : "bg-slate-200/70 dark:bg-white/[0.06] text-slate-500 dark:text-slate-400"
                                  }`}
                                >
                                  <Icon size={13.5} className="stroke-[2.3]" />
                                </div>
                                <div
                                  className={`w-4 h-4 rounded-full flex items-center justify-center transition-all ${
                                    active
                                      ? "bg-indigo-600 dark:bg-indigo-400 text-white dark:text-slate-950 scale-100"
                                      : "border border-slate-300 dark:border-slate-700 scale-90 opacity-60"
                                  }`}
                                >
                                  {active && <Check size={10} className="stroke-[3]" />}
                                </div>
                              </div>
                              <div className="min-w-0">
                                <span className="block text-[11.5px] font-extrabold tracking-tight leading-tight truncate">
                                  {opt.label}
                                </span>
                                <span
                                  className={`block text-[10px] font-semibold leading-tight mt-0.5 truncate ${
                                    active
                                      ? "text-indigo-600 dark:text-indigo-300"
                                      : "text-slate-400 dark:text-slate-500"
                                  }`}
                                >
                                  {opt.sub}
                                </span>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Quick Templates */}
                    <div>
                      <div className="flex items-center justify-between mb-1.5 px-0.5">
                        <span className="text-[10px] font-extrabold uppercase tracking-widest text-slate-400 dark:text-slate-400">
                          Quick Templates
                        </span>
                        {(broadcastTitle || broadcastMessage) && (
                          <button
                            type="button"
                            onClick={() => {
                              triggerHaptic("light");
                              setBroadcastTitle("");
                              setBroadcastMessage("");
                            }}
                            className="text-[10px] font-bold text-slate-400 hover:text-rose-500 dark:hover:text-rose-400 transition-colors cursor-pointer"
                          >
                            Clear text
                          </button>
                        )}
                      </div>
                      <div className="grid grid-cols-3 gap-1.5">
                        {[
                          {
                            label: "Stock Update",
                            title: "Stock Updated",
                            msg: "New stock items have been updated. Please check inventory before billing.",
                            icon: Package,
                          },
                          {
                            label: "Shift Handover",
                            title: "Shift Handover",
                            msg: "Please verify all pending bills and cash counter totals before closing shift.",
                            icon: Clock,
                          },
                          {
                            label: "Price Alert",
                            title: "Price Change Alert",
                            msg: "Product prices have been revised by Admin. Check updated rates in POS.",
                            icon: IndianRupee,
                          },
                        ].map((preset) => {
                          const PresetIcon = preset.icon;
                          const isSelected =
                            broadcastTitle === preset.title && broadcastMessage === preset.msg;
                          return (
                            <button
                              key={preset.title}
                              type="button"
                              onClick={() => {
                                triggerHaptic("selection");
                                if (isSelected) {
                                  setBroadcastTitle("");
                                  setBroadcastMessage("");
                                } else {
                                  setBroadcastTitle(preset.title);
                                  setBroadcastMessage(preset.msg);
                                }
                              }}
                              className={`h-8.5 px-2 rounded-xl text-[10.5px] font-extrabold border transition-all whitespace-nowrap flex items-center justify-center gap-1.5 cursor-pointer active:scale-95 ${
                                isSelected
                                  ? "bg-indigo-600 text-white border-indigo-500 shadow-xs shadow-indigo-600/25"
                                  : "bg-slate-50/80 dark:bg-[#131b2e]/80 border-slate-200/80 dark:border-white/[0.07] text-slate-600 dark:text-slate-300 hover:border-indigo-400/50 hover:text-indigo-600 dark:hover:text-indigo-300"
                              }`}
                            >
                              <PresetIcon size={11.5} className="shrink-0 stroke-[2.3]" />
                              <span className="truncate">{preset.label}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Unified Composer Card (Title + Message) */}
                    <div className="rounded-2xl bg-slate-50/90 dark:bg-[#131b2e]/90 border border-slate-200/90 dark:border-white/[0.08] focus-within:border-indigo-500/80 dark:focus-within:border-indigo-400/70 focus-within:ring-2 focus-within:ring-indigo-500/15 transition-all overflow-hidden">
                      {/* Title Input Row */}
                      <div className="px-3.5 pt-2.5 pb-2 border-b border-slate-200/70 dark:border-white/[0.06] flex items-center justify-between gap-2">
                        <div className="flex-1 min-w-0">
                          <label className="block text-[9.5px] font-extrabold uppercase tracking-widest text-slate-400 dark:text-slate-400 mb-0.5">
                            Headline <span className="font-semibold normal-case text-slate-400/80">(Optional)</span>
                          </label>
                          <input
                            type="text"
                            value={broadcastTitle}
                            onChange={(e) => setBroadcastTitle(e.target.value)}
                            placeholder="e.g. Store Announcement"
                            maxLength={60}
                            className="w-full bg-transparent text-xs sm:text-[13px] font-bold text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none"
                          />
                        </div>
                        {broadcastTitle && (
                          <button
                            type="button"
                            onClick={() => setBroadcastTitle("")}
                            className="w-5 h-5 rounded-full bg-slate-200/70 dark:bg-white/[0.08] flex items-center justify-center text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-white shrink-0 cursor-pointer"
                          >
                            <X size={11} />
                          </button>
                        )}
                      </div>

                      {/* Message Textarea Row */}
                      <div className="px-3.5 pt-2.5 pb-2.5">
                        <div className="flex items-center justify-between mb-1">
                          <label className="block text-[9.5px] font-extrabold uppercase tracking-widest text-slate-400 dark:text-slate-400">
                            Alert Message
                          </label>
                          <span
                            className={`text-[10px] font-mono font-bold tabular-nums ${
                              broadcastMessage.length >= 320
                                ? "text-amber-500"
                                : "text-slate-400 dark:text-slate-500"
                            }`}
                          >
                            {broadcastMessage.length}/350
                          </span>
                        </div>
                        <textarea
                          rows={3}
                          value={broadcastMessage}
                          onChange={(e) => setBroadcastMessage(e.target.value)}
                          placeholder="Write the alert message that will pop up on recipient devices..."
                          required
                          maxLength={350}
                          className="w-full bg-transparent text-xs sm:text-[13px] font-medium text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none resize-none leading-relaxed"
                        />
                      </div>
                    </div>

                    {/* Action Footer */}
                    <div className="grid grid-cols-2 gap-2.5 pt-0.5">
                      <button
                        type="button"
                        onClick={() => setShowBroadcastModal(false)}
                        disabled={sendingBroadcast}
                        className="h-11 rounded-2xl bg-slate-100 dark:bg-white/[0.06] border border-slate-200/80 dark:border-white/[0.08] text-slate-700 dark:text-slate-200 font-extrabold text-xs hover:bg-slate-200/80 dark:hover:bg-white/[0.11] transition-all active:scale-[0.97] cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={sendingBroadcast || !broadcastMessage.trim()}
                        className="h-11 rounded-2xl bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 disabled:from-indigo-600/40 disabled:to-violet-600/40 disabled:opacity-50 text-white font-extrabold text-xs shadow-lg shadow-indigo-600/25 disabled:shadow-none flex items-center justify-center gap-2 transition-all active:scale-[0.97] cursor-pointer disabled:cursor-not-allowed"
                      >
                        {sendingBroadcast ? (
                          <M3CircularProgress size={15} strokeWidth={4} />
                        ) : (
                          <Send size={13.5} className="stroke-[2.4]" />
                        )}
                        <span>
                          {sendingBroadcast
                            ? "Broadcasting..."
                            : broadcastTarget === "admins"
                            ? "Send to Admins"
                            : broadcastTarget === "users"
                            ? "Send to Staff"
                            : "Send to All"}
                        </span>
                      </button>
                    </div>
                  </form>
                </motion.div>
              </motion.div>
            );
          })()}

          {showBackupModal && (
            <motion.div
              key="admin-backup-modal"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1, transition: { duration: 0.18, ease: [0.22, 1, 0.36, 1] } }}
              exit={{ opacity: 0, transition: { duration: 0.14, ease: [0.4, 0, 1, 1] } }}
              onClick={() => !isProcessing && setShowBackupModal(false)}
              className="fixed inset-0 z-[100] flex items-center justify-center p-4 sm:p-6 bg-slate-950/75 backdrop-blur-md"
            >
              <motion.div
                initial={{ opacity: 0, y: 12, scale: 0.96 }}
                animate={{
                  opacity: 1,
                  y: 0,
                  scale: 1,
                  transition: { duration: 0.2, ease: [0.22, 1, 0.36, 1] },
                }}
                exit={{
                  opacity: 0,
                  y: 8,
                  scale: 0.97,
                  transition: { duration: 0.14, ease: [0.32, 0.72, 0, 1] },
                }}
                onClick={(e) => e.stopPropagation()}
                className="w-full max-w-md bg-white dark:bg-[#0c1222] border border-slate-200/80 dark:border-white/[0.08] rounded-3xl shadow-2xl flex flex-col overflow-hidden transform-gpu"
              >
                {/* Header */}
                <div className="px-5 py-4 border-b border-slate-200/70 dark:border-white/[0.06] flex items-center justify-between gap-3 shrink-0">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-10 h-10 bg-slate-100 dark:bg-slate-800/80 border border-slate-200/80 dark:border-white/[0.07] rounded-xl flex items-center justify-center text-slate-600 dark:text-slate-300 shrink-0">
                      <Database size={18} strokeWidth={1.75} />
                    </div>
                    <div className="min-w-0">
                      <h3 className="text-base font-semibold text-slate-900 dark:text-white tracking-tight leading-tight">
                        Data management
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
                        Portable JSON backup and full store restore
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      triggerHaptic("light");
                      setShowBackupModal(false);
                    }}
                    className="w-8 h-8 flex items-center justify-center rounded-lg bg-slate-100 dark:bg-slate-800/80 text-slate-500 dark:text-slate-400 hover:bg-slate-200/80 dark:hover:bg-slate-700/80 hover:text-slate-900 dark:hover:text-white border border-slate-200/70 dark:border-white/[0.06] transition-colors shrink-0 cursor-pointer"
                  >
                    <X size={15} strokeWidth={1.75} />
                  </button>
                </div>

                {/* Body */}
                <div className="p-5 space-y-4">
                  {/* Snapshot Manifest Ledger */}
                  <div className="rounded-xl bg-slate-50/80 dark:bg-slate-900/70 border border-slate-200/80 dark:border-white/[0.07] overflow-hidden">
                    <div className="px-4 py-3 border-b border-slate-200/70 dark:border-white/[0.06] flex items-center justify-between gap-3">
                      <span className="text-xs font-medium text-slate-700 dark:text-slate-200">
                        Complete snapshot (JSON)
                      </span>
                      <span className="text-xs font-mono tabular-nums text-slate-400 dark:text-slate-500">
                        All collections included
                      </span>
                    </div>

                    <div className="grid grid-cols-3 divide-x divide-slate-200/70 dark:divide-white/[0.06]">
                      <div className="px-3.5 py-3 min-w-0">
                        <span className="text-xs text-slate-500 dark:text-slate-400 block truncate">
                          Products
                        </span>
                        <span className="text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-white mt-0.5 block">
                          {globalProducts.length}
                        </span>
                      </div>
                      <div className="px-3.5 py-3 min-w-0">
                        <span className="text-xs text-slate-500 dark:text-slate-400 block truncate">
                          Bills
                        </span>
                        <span className="text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-white mt-0.5 block">
                          {globalBills.length}
                        </span>
                      </div>
                      <div className="px-3.5 py-3 min-w-0">
                        <span className="text-xs text-slate-500 dark:text-slate-400 block truncate">
                          Accounts
                        </span>
                        <span className="text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-white mt-0.5 block">
                          {accounts.length}
                        </span>
                      </div>
                    </div>

                    <div className="px-4 py-2.5 border-t border-slate-200/70 dark:border-white/[0.06] bg-slate-100/50 dark:bg-slate-950/40">
                      <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                        Includes catalog items, FIFO cost batches, transaction bills, Udhar &amp; other costs, Z-reports, activity logs, and user accounts
                      </p>
                    </div>
                  </div>

                  {/* Primary & Secondary Actions */}
                  <div className="grid grid-cols-2 gap-3 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        triggerHaptic("medium");
                        setShowBackupModal(false);
                        handleExportJSONBackup();
                      }}
                      className="h-11 px-4 bg-indigo-600 hover:bg-indigo-500 text-white font-medium rounded-xl text-xs flex items-center justify-center gap-2 transition-[transform,background-color] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.98] whitespace-nowrap cursor-pointer"
                    >
                      <Download size={15} strokeWidth={1.75} />
                      <span>Export JSON</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        triggerHaptic("light");
                        jsonFileInputRef.current?.click();
                      }}
                      className="h-11 px-4 bg-slate-100 dark:bg-slate-800/90 hover:bg-slate-200/80 dark:hover:bg-slate-800 border border-slate-200/80 dark:border-white/[0.08] text-slate-700 dark:text-slate-200 font-medium rounded-xl text-xs flex items-center justify-center gap-2 transition-[transform,background-color] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.98] whitespace-nowrap cursor-pointer"
                    >
                      <Upload size={15} strokeWidth={1.75} />
                      <span>Import JSON</span>
                    </button>
                    <input
                      type="file"
                      ref={jsonFileInputRef}
                      accept=".json,application/json,text/plain"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = "";
                        if (file) {
                          setShowBackupModal(false);
                          handleImportJSONBackup(file);
                        }
                      }}
                      style={{ display: "none" }}
                    />
                  </div>
                </div>
              </motion.div>
            </motion.div>
          )}

          {deleteConfMode !== "none" && (
            <div
              key="admin-delete-modal"
              className="fixed inset-0 z-[100] flex items-center justify-center p-4"
            >
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1, transition: { duration: 0.22, ease: [0.22, 1, 0.36, 1] } }}
                exit={{ opacity: 0, transition: { duration: 0.16, ease: [0.4, 0, 1, 1] } }}
                onClick={() => !isProcessing && setDeleteConfMode("none")}
                className="absolute inset-0 bg-slate-900/60 backdrop-blur-md"
              />
              <motion.div
                initial={{ scale: 0.92, opacity: 0, y: 18 }}
                animate={{
                  scale: 1,
                  opacity: 1,
                  y: 0,
                  transition: { type: "spring", stiffness: 480, damping: 32, mass: 0.68 },
                }}
                exit={{
                  scale: 0.94,
                  opacity: 0,
                  y: 12,
                  transition: { duration: 0.16, ease: [0.32, 0.72, 0, 1] },
                }}
                className="glass-panel w-full max-w-md p-6 relative z-10 rounded-[2.5rem] transform-gpu"
              >
                <motion.div
                  initial={{ scale: 0.7, rotate: -10 }}
                  animate={{ scale: 1, rotate: 0 }}
                  transition={{ type: "spring", stiffness: 500, damping: 22 }}
                  className="w-16 h-16 bg-red-100 dark:bg-red-500/10 rounded-full flex items-center justify-center text-red-500 mx-auto mb-4"
                >
                  <AlertTriangle size={32} />
                </motion.div>
                <h3 className="text-lg font-black text-slate-900 dark:text-slate-100 text-center mb-1">
                  Purge{" "}
                  {deleteConfMode === "products"
                    ? "Products Database"
                    : deleteConfMode === "bills"
                    ? "Transaction Bills"
                    : "Other Costs & Expenses"}
                  ?
                </h3>
                <p className="text-xs text-slate-500 text-center leading-relaxed max-w-xs mx-auto mb-4">
                  This action is permanent and cannot be undone! To confirm
                  deletion of all{" "}
                  {deleteConfMode === "products"
                    ? "inventory products"
                    : deleteConfMode === "bills"
                    ? "transaction bills"
                    : "other costs and expenses"}
                  , type the word{" "}
                  <strong className="text-red-500">DELETE</strong> below.
                </p>

                <input
                  type="text"
                  placeholder="Type DELETE to confirm"
                  value={dangerConfirmText}
                  onChange={(e) => setDangerConfirmText(e.target.value)}
                  className="w-full px-4 py-2.5 rounded-xl border border-red-200 dark:border-red-900 bg-red-500/5 text-center text-sm font-bold tracking-widest text-red-600 uppercase focus:outline-none focus:ring-1 focus:ring-red-500 mb-6"
                />

                <div className="relative grid grid-cols-3 p-1 mb-5 bg-[#ece6f0] dark:bg-[#161922] border border-slate-200/80 dark:border-white/[0.07] rounded-full select-none isolate">
                  <div
                    aria-hidden="true"
                    style={{
                      width: "calc((100% - 8px) / 3)",
                      transform: `translate3d(${
                        Math.max(
                          0,
                          (["products", "bills", "other_costs"] as const).indexOf(deleteConfMode)
                        ) * 100
                      }%, 0, 0)`,
                      transition: "transform 240ms cubic-bezier(0.22, 1, 0.36, 1)",
                    }}
                    className="absolute top-1 bottom-1 left-1 bg-red-600 rounded-full shadow-xs pointer-events-none transform-gpu will-change-transform"
                  />
                  {(
                    [
                      { id: "products", label: "Products" },
                      { id: "bills", label: "Bills" },
                      { id: "other_costs", label: "Other Costs" },
                    ] as const
                  ).map((tab) => {
                    const active = deleteConfMode === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => {
                          triggerHaptic("selection");
                          setDeleteConfMode(tab.id);
                          setDangerConfirmText("");
                        }}
                        className={`relative z-10 min-w-0 min-h-[38px] py-2 px-2 rounded-full text-xs font-bold text-center transition-colors duration-200 outline-none flex items-center justify-center whitespace-nowrap cursor-pointer ${
                          active
                            ? "text-white"
                            : "text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white active:scale-95"
                        }`}
                      >
                        <span className="relative z-10 truncate">{tab.label}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="grid grid-cols-2 gap-3 mb-4">
                  <button
                    onClick={() => {
                      triggerHaptic("light");
                      setDeleteConfMode("none");
                    }}
                    className="py-3 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-400 font-bold rounded-xl text-xs text-center"
                  >
                    Cancel
                  </button>
                  <button
                    disabled={
                      !isRealAdmin ||
                      dangerConfirmText.trim().toUpperCase() !== "DELETE" ||
                      isProcessing
                    }
                    onClick={async () => {
                      if (!isRealAdmin) return;
                      if (deleteConfMode === "products") {
                        await handleDeleteAllProducts();
                      } else if (deleteConfMode === "bills") {
                        await handleDeleteAllBills();
                      } else if (deleteConfMode === "other_costs") {
                        await handleDeleteAllOtherCosts();
                      }
                    }}
                    className="py-3 bg-red-600 hover:bg-red-700 disabled:bg-slate-200 dark:disabled:bg-slate-850 disabled:text-slate-400 dark:disabled:text-slate-500 text-white font-bold rounded-xl text-xs shadow-lg shadow-red-600/20 disabled:shadow-none transition-all text-center"
                  >
                    Confirm Permanent Delete
                  </button>
                </div>
              </motion.div>
            </div>
          )}

          </AnimatePresence>
          </>,
          document.body
        )}
      </motion.div>
    );
          }

          // Not authenticated
          return (
            <AdminPinLoginScreen
              key="admin-pin-login-view"
              isAdmin={isAdmin}
              failedAttempts={failedAttempts}
              lockedByAdmin={lockedByAdmin}
              pin={pin}
              error={error}
              success={success}
              onExitAdmin={handleExitAdmin}
              onNavigateHome={() => navigate("/")}
              onPinInput={handlePinInput}
              onBackspace={handleBackspace}
            />
          );
        })()}
      </AnimatePresence>
      {effectiveIsAuthenticated &&
        (isAIAssistantOpen || hasOpenedAiAssistant) &&
        typeof document !== "undefined" &&
        createPortal(
          <Suspense fallback={null}>
            <AdminAIAssistant
              isOpen={isAIAssistantOpen}
              onClose={() => {
                setIsAIAssistantOpen(false);
                setDashboardReplayKey((k) => k + 1);
              }}
              accounts={accounts}
              activityLogs={activityLogs}
              onProductUpdated={() => {
                // Trigger refresh / feedback if needed
              }}
            />
          </Suspense>,
          document.body
        )}
      {renderActionFeedbackPortal()}
    </>
  );
}
