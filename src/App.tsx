/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState, useRef } from "react";
import { BrowserRouter, Routes, Route, useLocation, useNavigate } from "react-router-dom";
import { AnimatePresence, motion, MotionConfig } from "motion/react";
import { BottomNav } from "./components/BottomNav";
import { InAppNotificationBanner } from "./components/InAppNotificationBanner";
import { Home } from "./pages/Home";
import { Products } from "./pages/Products";
import { History } from "./pages/History";
import { Analytics } from "./pages/Analytics";
import { Settings } from "./pages/Settings";
import { Checkout } from "./pages/Checkout";
import { Admin } from "./pages/Admin";
import { AllBills } from "./pages/AllBills";
import { OtherCosts } from "./pages/OtherCosts";
import { Login } from "./pages/Login";
import { Account } from "./pages/Account";
import { PrivacyPolicy } from "./pages/PrivacyPolicy";
import { AuthProvider, useAuth } from "./lib/AuthContext";
import { CartProvider } from "./lib/CartContext";

import {
  ProductsProvider,
  useGlobalProducts,
  getDeletedProductIds,
  getDeletedProductNames,
} from "./lib/ProductsContext";
import { BillsProvider, useGlobalBills } from "./lib/BillsContext";
import { getImageUrl } from "./lib/imageUtils";
import { KeepAwake } from "@capacitor-community/keep-awake";
import { Capacitor } from "@capacitor/core";
import { SplashScreen } from "@capacitor/splash-screen";
import { LocalNotifications } from "@capacitor/local-notifications";
import { AlertOctagon, Bell, WifiOff, RefreshCw, AlertTriangle, IndianRupee, Download, ArrowRight, X, CheckCircle2 } from "lucide-react";
import { useAppVersionCheck, triggerInstantApkDownload, cancelApkDownload, parseReleaseNotes } from "./lib/versionCheck";
import { renderInlineTokens } from "./components/ai/AiMarkdownContent";
import {
  pullCloudflareEvents,
  startCloudflareEventStream,
  getUnifiedEventCursor,
  getOrSeedUserInstallBaselineTs,
  shouldDisplayInAppBroadcast,
  getCanonicalAccountSlug,
  getAccountIdentityTokens,
  isAcknowledgedByAccount,
  recordLocalAccountAlertAck,
  wasAccountAlertAcknowledged,
  acknowledgeCloudflareEvent,
  normalizeAccountEmail,
  EVENT_EXPIRY_TTL_MS,
} from "./lib/cloudflareEvents";
import { triggerHaptic } from "./lib/haptics";
import {
  doc,
  onSnapshot,
  getDocs,
  collection,
  deleteDoc,
  setDoc,
  query,
  orderBy,
  limit,
  arrayUnion,
} from "firebase/firestore";
import { db } from "./lib/firebase";
import {
  getOfflinePendingBills,
  syncOfflinePendingBills,
  retryAllOfflineConflictBills,
  SyncConflictRecord,
  getEffectiveProductCost,
  Product,
} from "./lib/firestoreHooks";
import {
  ensureNotificationChannel,
  formatPrice,
  getAppBusinessIsoDate,
  getDeviceId,
  isLocalSecurityAlertTriggered,
  isPerformanceModeEnabled,
  markNativeAlertHandled,
  syncNativeNotificationContext,
  wasNativeAlertHandled,
} from "./lib/utils";

const formatDateToDMY = (timestamp: number | string | Date) => {
  const d = new Date(timestamp);
  if (isNaN(d.getTime())) return "";
  const day = String(d.getDate()).padStart(2, "0");
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const year = d.getFullYear();
  return `${day}/${month}/${year}`;
};

function AnimatedRoutes({ performanceMode }: { performanceMode: boolean }) {
  const location = useLocation();
  const { isAdmin, isRealAdmin } = useAuth();

  useEffect(() => {
    // Reset main scroll container to top on route navigation
    const scrollContainer = document.getElementById("app-scroll-container");
    if (scrollContainer) {
      scrollContainer.scrollTo({ top: 0, left: 0, behavior: "instant" as ScrollBehavior });
    }

    // Keep adminAuth active for permanent admins; only clear temporary PIN unlock when leaving admin pages
    if (isRealAdmin || isAdmin) {
      sessionStorage.setItem("adminAuth", "true");
    } else {
      const adminRoutes = ["/admin", "/all-bills", "/analytics", "/other-costs"];
      if (!adminRoutes.includes(location.pathname)) {
        sessionStorage.removeItem("adminAuth");
        window.dispatchEvent(new Event("adminAuthChanged"));
      }
    }
  }, [location.pathname, isAdmin, isRealAdmin]);

  return (
    <AnimatePresence mode="wait" initial={false}>
      <Routes location={location} key={location.pathname}>
        <Route path="/" element={<Home />} />
        <Route path="/checkout" element={<Checkout />} />
        <Route path="/products" element={<Products />} />
        <Route path="/history" element={<History />} />
        <Route path="/admin" element={<Admin />} />
        <Route path="/all-bills" element={<AllBills />} />
        <Route path="/analytics" element={<Analytics />} />
        <Route path="/other-costs" element={<OtherCosts />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="/account" element={<Account />} />
        <Route path="/privacy" element={<PrivacyPolicy />} />
      </Routes>
    </AnimatePresence>
  );
}

function AppContent() {
  const { user, loading, isAdmin, isRealAdmin } = useAuth();
  const {
    appVersion,
    latestRelease,
    checkingVersion,
    isOutdated,
    canPassUpdate,
    graceDaysLeft,
    passedThisSession,
    passUpdateThisTime,
    refreshVersionCheck,
    downloadState,
  } = useAppVersionCheck();
  const [performanceMode, setPerformanceMode] = useState<boolean>(() =>
    isPerformanceModeEnabled(user?.uid)
  );
  const [securityMessage, setSecurityMessage] = useState<any | null>(null);
  const [broadcastNotification, setBroadcastNotification] = useState<any | null>(null);
  const [showExitToast, setShowExitToast] = useState(false);

  useEffect(() => {
    const syncPerformanceMode = (e?: Event) => {
      if (!user?.uid) {
        setPerformanceMode(false);
        document.documentElement.classList.remove("performance-mode");
        return;
      }
      const custom = e as CustomEvent<{ enabled?: boolean }> | undefined;
      const enabled =
        custom?.detail?.enabled !== undefined
          ? Boolean(custom.detail.enabled)
          : isPerformanceModeEnabled(user.uid);
      setPerformanceMode(enabled);
      document.documentElement.classList.toggle("performance-mode", enabled);
    };
    syncPerformanceMode();
    window.addEventListener("performanceModeChanged", syncPerformanceMode);
    return () => window.removeEventListener("performanceModeChanged", syncPerformanceMode);
  }, [user?.uid]);

  useEffect(() => {
    let timer: any;
    const handleExitToast = () => {
      setShowExitToast(true);
      clearTimeout(timer);
      timer = setTimeout(() => {
        setShowExitToast(false);
      }, 2000);
    };

    window.addEventListener('showExitToast', handleExitToast);
    return () => {
      window.removeEventListener('showExitToast', handleExitToast);
      clearTimeout(timer);
    };
  }, []);
  
  // Ref to prevent double notifications in the same session
  const lastNotifiedRef = useRef<number>(0);
  const appMountTimeRef = useRef<number>(Date.now());
  const isInitialSecurityPassRef = useRef<boolean>(true);
  const isInitialStockPassRef = useRef<boolean>(true);

  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== "undefined" ? navigator.onLine : true
  );
  const [offlineQueueCount, setOfflineQueueCount] = useState<number>(() =>
    getOfflinePendingBills().length
  );
  const [isSyncingOffline, setIsSyncingOffline] = useState(false);
  const [offlineConflictAlerts, setOfflineConflictAlerts] = useState<SyncConflictRecord[]>([]);
  const [isRetryingConflicts, setIsRetryingConflicts] = useState(false);

  const accountAckDocId = user?.uid
    ? `alert_acks_${getCanonicalAccountSlug(user.uid, user.email)}`
    : "";

  const dismissTopConflictAlert = () => {
    const target = offlineConflictAlerts[0];
    if (target?.id && user?.uid) {
      const accountSlug = getCanonicalAccountSlug(user.uid, user.email);
      const normEmail = normalizeAccountEmail(user.email);
      const identityTokens = getAccountIdentityTokens(user.uid, normEmail);
      const ts = Number(target.failedAt || target.conflictDetectedAt || target.billDate) || Date.now();
      const canonicalKey = `offline_conflict_${target.id}`;
      try {
        for (const k of [
          `dismissed_sync_conflict_ids_${user.uid}`,
          `dismissed_sync_conflict_ids_${accountSlug}`,
        ]) {
          const prev = JSON.parse(localStorage.getItem(k) || "[]");
          const next = Array.from(new Set([...(Array.isArray(prev) ? prev : []), target.id])).slice(-200);
          localStorage.setItem(k, JSON.stringify(next));
        }
      } catch {}

      markNativeAlertHandled("conflict", target.id, ts);
      markNativeAlertHandled("conflict", canonicalKey, ts);

      setDoc(
        doc(db, "sync_conflicts", target.id),
        {
          acknowledgedBy: arrayUnion(...identityTokens),
          ...(normEmail ? { acknowledgedEmails: arrayUnion(normEmail) } : {}),
        },
        { merge: true }
      ).catch(() => {});

      if (accountAckDocId) {
        setDoc(
          doc(db, "settings", accountAckDocId),
          {
            uid: user.uid,
            email: normEmail,
            dismissedConflictIds: arrayUnion(target.id),
            updatedAt: Date.now(),
          },
          { merge: true }
        ).catch(() => {});
      }

      acknowledgeCloudflareEvent({
        uid: user.uid,
        email: normEmail,
        kind: "conflict",
        eventIds: [target.id, canonicalKey],
        canonicalKeys: [canonicalKey],
        timestamp: ts,
      }).catch(() => {});
    }
    setOfflineConflictAlerts((prev) => prev.slice(1));
  };

  const handleRetryAllOfflineBills = async () => {
    if (isRetryingConflicts) return;
    setIsRetryingConflicts(true);
    try {
      const toRetry = [...offlineConflictAlerts];
      setOfflineConflictAlerts([]);
      await retryAllOfflineConflictBills(toRetry);
    } catch (err) {
      console.warn("Retry all offline bills failed:", err);
    } finally {
      setIsRetryingConflicts(false);
    }
  };

  useEffect(() => {
    let retryIntervalId: number | null = null;
    let deferredRetryTimerId: number | null = null;

    const attemptSyncIfOnline = () => {
      if (typeof navigator === "undefined" || navigator.onLine) {
        if (getOfflinePendingBills().length > 0) {
          syncOfflinePendingBills().catch(() => {});
        }
      }
    };

    const handleOnline = () => {
      setIsOnline(true);
      syncOfflinePendingBills().catch(() => {});
    };
    const handleOffline = () => setIsOnline(false);
    const handleQueueUpdated = (e: Event) => {
      const custom = e as CustomEvent<{ count?: number }>;
      const count =
        custom.detail?.count !== undefined
          ? custom.detail.count
          : getOfflinePendingBills().length;
      setOfflineQueueCount(count);
    };
    const handleSyncDeferred = () => {
      if (deferredRetryTimerId !== null) window.clearTimeout(deferredRetryTimerId);
      deferredRetryTimerId = window.setTimeout(() => {
        attemptSyncIfOnline();
      }, 4500);
    };
    const handleSyncState = (e: Event) => {
      const custom = e as CustomEvent<{ syncing?: boolean; count?: number }>;
      setIsSyncingOffline(Boolean(custom.detail?.syncing));
      if (custom.detail?.count !== undefined) {
        setOfflineQueueCount(custom.detail.count);
      }
    };
    const handleConflictDetected = (e: Event) => {
      const custom = e as CustomEvent<SyncConflictRecord>;
      const conflict = custom.detail;
      if (!conflict) return;
      setOfflineConflictAlerts((prev) => {
        const existsIdx = prev.findIndex((c) => c.id === conflict.id);
        if (existsIdx !== -1) {
          const updated = [...prev];
          updated[existsIdx] = conflict;
          return updated;
        }
        return [...prev, conflict];
      });
    };
    const handleConflictResolvedByRetry = (e: Event) => {
      const custom = e as CustomEvent<{ billId?: string; conflictId?: string }>;
      const cid = custom.detail?.conflictId;
      const bid = custom.detail?.billId;
      setOfflineConflictAlerts((prev) =>
        prev.filter((c) => c.id !== cid && c.billId !== bid)
      );
    };
    let wakeSyncTimerId: number | null = null;
    const scheduleAttemptSync = () => {
      if (wakeSyncTimerId !== null) window.clearTimeout(wakeSyncTimerId);
      wakeSyncTimerId = window.setTimeout(() => {
        wakeSyncTimerId = null;
        attemptSyncIfOnline();
      }, 650);
    };
    const handleVisibilityAttempt = () => {
      if (document.visibilityState === "visible") {
        scheduleAttemptSync();
      }
    };

    if (typeof navigator === "undefined" || navigator.onLine) {
      syncOfflinePendingBills().catch(() => {});
    }

    // Periodic 8-second auto-retry whenever offline pending bills remain in queue (fixes stale navigator.onLine / WebView reconnects)
    retryIntervalId = window.setInterval(() => {
      attemptSyncIfOnline();
    }, 8000);

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    window.addEventListener("appResumed", scheduleAttemptSync);
    window.addEventListener("focus", scheduleAttemptSync);
    document.addEventListener("visibilitychange", handleVisibilityAttempt);
    window.addEventListener("offlineQueueUpdated", handleQueueUpdated);
    window.addEventListener("offlineSyncDeferred", handleSyncDeferred);
    window.addEventListener("offlineSyncStateChanged", handleSyncState);
    window.addEventListener("offlineSyncConflictDetected", handleConflictDetected);
    window.addEventListener("offlineConflictResolvedByRetry", handleConflictResolvedByRetry);
    return () => {
      if (retryIntervalId !== null) window.clearInterval(retryIntervalId);
      if (deferredRetryTimerId !== null) window.clearTimeout(deferredRetryTimerId);
      if (wakeSyncTimerId !== null) window.clearTimeout(wakeSyncTimerId);
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("appResumed", scheduleAttemptSync);
      window.removeEventListener("focus", scheduleAttemptSync);
      document.removeEventListener("visibilitychange", handleVisibilityAttempt);
      window.removeEventListener("offlineQueueUpdated", handleQueueUpdated);
      window.removeEventListener("offlineSyncDeferred", handleSyncDeferred);
      window.removeEventListener("offlineSyncStateChanged", handleSyncState);
      window.removeEventListener("offlineSyncConflictDetected", handleConflictDetected);
      window.removeEventListener("offlineConflictResolvedByRetry", handleConflictResolvedByRetry);
    };
  }, []);

  // Global real-time listener for Firestore `sync_conflicts` to keep in-app conflict modal state synced
  // (OS push notifications are delivered exclusively by the authoritative Cloudflare Server Notification Hub)
  useEffect(() => {
    if (!user?.uid) return;
    const accountSlug = getCanonicalAccountSlug(user.uid, user.email);
    const dismissedKey = `dismissed_sync_conflict_ids_${user.uid}`;
    const dismissedSlugKey = `dismissed_sync_conflict_ids_${accountSlug}`;

    const readIdSet = (...keys: string[]): Set<string> => {
      const set = new Set<string>();
      for (const k of keys) {
        try {
          const raw = localStorage.getItem(k);
          if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
              parsed.forEach((id) => set.add(String(id)));
            }
          }
        } catch {}
      }
      return set;
    };

    const unsubscribe = onSnapshot(
      collection(db, "sync_conflicts"),
      (snapshot) => {
        const userCanSeeAll = Boolean(isRealAdmin);
        const dismissedIds = readIdSet(dismissedKey, dismissedSlugKey);

        const activeRelevant: SyncConflictRecord[] = [];
        snapshot.forEach((docSnap) => {
          const rawData = docSnap.data() as any;
          const rec = { ...(rawData as SyncConflictRecord), id: docSnap.id };
          if (rec.status !== "unresolved") return;
          if (!userCanSeeAll && rec.userId !== user.uid) return;
          if (
            isAcknowledgedByAccount(
              rawData?.acknowledgedBy,
              rawData?.acknowledgedEmails,
              user.uid,
              user.email
            ) ||
            wasAccountAlertAcknowledged({
              uid: user.uid,
              email: user.email,
              kind: "conflict",
              id: rec.id,
              canonicalKey: `offline_conflict_${rec.id}`,
            })
          ) {
            return;
          }
          activeRelevant.push(rec);
        });

        // Keep modal/banner state synced with any unresolved conflicts not dismissed by this account
        const modalCandidates = activeRelevant
          .filter((c) => !dismissedIds.has(c.id))
          .sort(
            (a, b) =>
              (Number(b.failedAt || b.conflictDetectedAt || b.billDate) || 0) -
              (Number(a.failedAt || a.conflictDetectedAt || a.billDate) || 0)
          );
        setOfflineConflictAlerts((prev) => {
          const byId = new Map<string, SyncConflictRecord>();
          modalCandidates.forEach((c) => byId.set(c.id, c));
          const prevStillUnresolved = prev.filter((p) => byId.has(p.id));
          const merged = [...prevStillUnresolved];
          for (const c of modalCandidates) {
            if (!merged.some((m) => m.id === c.id)) {
              merged.push(c);
            }
          }
          return merged;
        });
      },
      () => {}
    );

    return () => unsubscribe();
  }, [user?.uid, user?.email, isAdmin, isRealAdmin]);

  const getDismissedKey = (uid?: string, email?: string | null) => {
    const slug = getCanonicalAccountSlug(uid || user?.uid, email ?? user?.email);
    return slug !== "guest" ? `dismissedSecurityMessageTime_${slug}` : "dismissedSecurityMessageTime";
  };
  const getLegacyUidDismissedKey = (uid?: string) =>
    uid ? `dismissedSecurityMessageTime_${uid}` : user ? `dismissedSecurityMessageTime_${user.uid}` : "dismissedSecurityMessageTime";
  const getNotifiedKey = (uid?: string) =>
    uid ? `lastSecurityNotifiedTime_${uid}` : user ? `lastSecurityNotifiedTime_${user.uid}` : "lastSecurityNotifiedTime";

  const getStoredDismissedSecurityTime = (uid?: string, email?: string | null): number => {
    const bySlug = parseInt(localStorage.getItem(getDismissedKey(uid, email)) || "0", 10) || 0;
    const byUid = parseInt(localStorage.getItem(getLegacyUidDismissedKey(uid)) || "0", 10) || 0;
    return Math.max(bySlug, byUid);
  };

  const [dismissedMessageTime, setDismissedMessageTime] = useState<number>(() => {
    return getStoredDismissedSecurityTime();
  });

  // Keep state in sync with user changes and reset session baseline so new/switched accounts are never showered with old notifications
  useEffect(() => {
    appMountTimeRef.current = Date.now();
    isInitialSecurityPassRef.current = true;
    isInitialStockPassRef.current = true;
    if (!user) {
      setSecurityMessage(null);
      setDismissedMessageTime(0);
      lastNotifiedRef.current = 0;
      return;
    }
    const userDismissed = getStoredDismissedSecurityTime(user.uid, user.email);
    const userNotified = parseInt(localStorage.getItem(getNotifiedKey(user.uid)) || "0", 10);
    setDismissedMessageTime(userDismissed);
    lastNotifiedRef.current = userNotified;
  }, [user?.uid, user?.email]);

  // Synchronize auth role & deviceId into Android native SharedPreferences so background worker honors role, sender, and device boundaries.
  // Never wipe current_uid while Firebase Auth is still initializing on cold start (loading === true).
  useEffect(() => {
    if (loading) return;
    syncNativeNotificationContext(
      user?.uid || "",
      user?.email || "",
      Boolean(isRealAdmin),
      Boolean(isRealAdmin),
      getDeviceId()
    );
  }, [loading, user?.uid, user?.email, isAdmin, isRealAdmin]);

  const getNotifiedSecurityIdsKey = (uid?: string) =>
    uid ? `notified_security_ids_${uid}` : user ? `notified_security_ids_${user.uid}` : "notified_security_ids";

  const handleDismissSecurityMessage = (alertObj: any) => {
    const timestamp = Number(alertObj?.timestamp) || Date.now();
    setDismissedMessageTime((prev) => Math.max(prev, timestamp));
    setSecurityMessage(null);
    if (user?.uid) {
      const normEmail = normalizeAccountEmail(user.email);
      const accountSlug = getCanonicalAccountSlug(user.uid, normEmail);
      const identityTokens = getAccountIdentityTokens(user.uid, normEmail);

      localStorage.setItem(getDismissedKey(user.uid, normEmail), timestamp.toString());
      localStorage.setItem(getLegacyUidDismissedKey(user.uid), timestamp.toString());

      // Record per-account acknowledgment (both UID and normalized email) in Firestore so
      // acknowledging on 1 device (PC or Phone 1) dismisses it for all devices of this same account,
      // while other admin accounts still receive and acknowledge it independently!
      const updatedEvents = Array.isArray(alertObj?.events)
        ? alertObj.events.map((ev: any) => ({
            ...ev,
            acknowledgedBy: Array.from(
              new Set([
                ...(Array.isArray(ev?.acknowledgedBy) ? ev.acknowledgedBy : []),
                ...identityTokens,
              ])
            ),
            ...(normEmail
              ? {
                  acknowledgedEmails: Array.from(
                    new Set([
                      ...(Array.isArray(ev?.acknowledgedEmails) ? ev.acknowledgedEmails : []),
                      normEmail,
                    ])
                  ),
                }
              : {}),
          }))
        : undefined;

      setDoc(
        doc(db, "settings", "global_security_message"),
        {
          acknowledgedBy: arrayUnion(...identityTokens),
          ...(normEmail ? { acknowledgedEmails: arrayUnion(normEmail) } : {}),
          [`acknowledgedAtByAccount.${accountSlug}`]: timestamp,
          ...(updatedEvents ? { events: updatedEvents } : {}),
        },
        { merge: true }
      ).catch(() => {});

      const allIdsToAck = new Set<string>();
      const primaryId = alertObj?.alertId || alertObj?.id;
      if (primaryId) allIdsToAck.add(String(primaryId));
      if (Array.isArray(alertObj?.unreadEvents)) {
        alertObj.unreadEvents.forEach((ev: any) => {
          const eid = ev?.alertId || ev?.id;
          if (eid) allIdsToAck.add(String(eid));
        });
      }
      if (Array.isArray(alertObj?.events)) {
        alertObj.events.forEach((ev: any) => {
          const eid = ev?.alertId || ev?.id;
          if (eid) allIdsToAck.add(String(eid));
        });
      }

      const canonicalKeys: string[] = [];
      allIdsToAck.forEach((targetAlertId) => {
        const cleanId = String(targetAlertId).trim();
        if (!cleanId) return;
        const cKey = cleanId.startsWith("security_alert_") ? cleanId : `security_alert_${cleanId}`;
        canonicalKeys.push(cKey);
        markNativeAlertHandled("security", cleanId, timestamp);
        markNativeAlertHandled("security", cKey, timestamp);
        if (!cleanId.startsWith("legacy_") && !cleanId.startsWith("ev_")) {
          setDoc(
            doc(db, "security_alerts", cleanId),
            {
              acknowledgedBy: arrayUnion(...identityTokens),
              ...(normEmail ? { acknowledgedEmails: arrayUnion(normEmail) } : {}),
              [`acknowledgedAtByAccount.${accountSlug}`]: timestamp,
            },
            { merge: true }
          ).catch(() => {});
        }
      });

      if (accountAckDocId) {
        setDoc(
          doc(db, "settings", accountAckDocId),
          {
            uid: user.uid,
            email: normEmail,
            securityAckTs: timestamp,
            ...(allIdsToAck.size > 0
              ? { securityAckIds: arrayUnion(...Array.from(allIdsToAck)) }
              : {}),
            updatedAt: Date.now(),
          },
          { merge: true }
        ).catch(() => {});
      }

      acknowledgeCloudflareEvent({
        uid: user.uid,
        email: normEmail,
        kind: "security",
        eventIds: Array.from(allIdsToAck),
        canonicalKeys,
        timestamp,
      }).catch(() => {});
    }
  };

  // Admin Broadcast Notification Listener (Target: All, Admins Only, or Normal Users)
  const lastBroadcastNotifiedRef = useRef<number>(0);
  const latestFirestoreBroadcastRef = useRef<any | null>(null);
  const getDismissedBroadcastKey = (uid?: string, email?: string | null) => {
    const slug = getCanonicalAccountSlug(uid || user?.uid, email ?? user?.email);
    return slug !== "guest" ? `dismissedBroadcastTime_${slug}` : "dismissedBroadcastTime";
  };
  const getLegacyUidDismissedBroadcastKey = (uid?: string) =>
    uid ? `dismissedBroadcastTime_${uid}` : user ? `dismissedBroadcastTime_${user.uid}` : "dismissedBroadcastTime";
  const getNotifiedBroadcastKey = (uid?: string) =>
    uid ? `lastBroadcastNotifiedTime_${uid}` : user ? `lastBroadcastNotifiedTime_${user.uid}` : "lastBroadcastNotifiedTime";

  const getStoredDismissedBroadcastTime = (uid?: string, email?: string | null): number => {
    const bySlug = parseInt(localStorage.getItem(getDismissedBroadcastKey(uid, email)) || "0", 10) || 0;
    const byUid = parseInt(localStorage.getItem(getLegacyUidDismissedBroadcastKey(uid)) || "0", 10) || 0;
    return Math.max(bySlug, byUid);
  };

  const [dismissedBroadcastTime, setDismissedBroadcastTime] = useState<number>(() => {
    return getStoredDismissedBroadcastTime();
  });

  useEffect(() => {
    if (!user) {
      setBroadcastNotification(null);
      setDismissedBroadcastTime(0);
      lastBroadcastNotifiedRef.current = 0;
      latestFirestoreBroadcastRef.current = null;
      return;
    }
    const currentUid = user.uid;
    const currentEmail = normalizeAccountEmail(user.email);
    setDismissedBroadcastTime(getStoredDismissedBroadcastTime(currentUid, currentEmail));
    lastBroadcastNotifiedRef.current = parseInt(
      localStorage.getItem(getNotifiedBroadcastKey(currentUid)) || "0",
      10
    );

    const deviceId = getDeviceId();
    const userCreatedAt = user?.metadata?.creationTime
      ? new Date(user.metadata.creationTime).getTime()
      : 0;
    const installBaselineTs = getOrSeedUserInstallBaselineTs(currentUid, userCreatedAt);
    const getLatestDismissedTs = () => getStoredDismissedBroadcastTime(currentUid, currentEmail);

    const broadcastDocRef = doc(db, "settings", "admin_broadcast_notification");
    const unsubBroadcast = onSnapshot(
      broadcastDocRef,
      (docSnap) => {
        if (!docSnap.exists()) {
          latestFirestoreBroadcastRef.current = null;
          setBroadcastNotification(null);
          return;
        }
        const data = docSnap.data();
        latestFirestoreBroadcastRef.current = data;
        const ts = Number(data?.timestamp) || 0;
        const now = Date.now();
        // Automatically purge broadcast notifications older than 1 day (24 hours)
        if (!ts || now - ts >= EVENT_EXPIRY_TTL_MS) {
          setBroadcastNotification(null);
          deleteDoc(broadcastDocRef).catch(() => {});
          return;
        }

        const dismissedTs = getLatestDismissedTs();
        if (
          !shouldDisplayInAppBroadcast(data, {
            uid: currentUid,
            email: currentEmail,
            deviceId,
            isAdmin,
            isRealAdmin,
            dismissedTs,
            userCreatedAt,
            installBaselineTs,
            now,
          })
        ) {
          setBroadcastNotification(null);
          const ackDevices = Array.isArray(data?.acknowledgedDevices) ? data.acknowledgedDevices : [];
          const ackedByAcct = isAcknowledgedByAccount(
            data?.acknowledgedBy,
            (data as any)?.acknowledgedEmails,
            currentUid,
            currentEmail,
            (data as any)?.acknowledgedAtByAccount,
            ts
          );
          if (
            ts > 0 &&
            (ts <= dismissedTs ||
              (deviceId && ackDevices.includes(deviceId)) ||
              ackedByAcct)
          ) {
            recordLocalAccountAlertAck({
              uid: currentUid,
              email: currentEmail,
              kind: "broadcast",
              keys: [`admin_broadcast_${ts}`, `broadcast_${ts}`],
              timestamp: ts,
            });
            localStorage.setItem(getDismissedBroadcastKey(currentUid, currentEmail), String(Math.max(dismissedTs, ts)));
            localStorage.setItem(getLegacyUidDismissedBroadcastKey(currentUid), String(Math.max(dismissedTs, ts)));
            setDismissedBroadcastTime((prev) => Math.max(prev, ts));
          }
          return;
        }

        setBroadcastNotification(data);
      },
      (err) => {
        console.warn("Broadcast notification listener error bypassed", err);
      }
    );

    const handleCloudflareBroadcast = (event: Event) => {
      const ev = (event as CustomEvent)?.detail;
      if (!ev) return;
      const ts = Number(ev.timestamp || ev.cursor) || 0;
      const liveFs =
        latestFirestoreBroadcastRef.current &&
        Number(latestFirestoreBroadcastRef.current.timestamp) === ts
          ? latestFirestoreBroadcastRef.current
          : null;
      const mergedAckBy = Array.from(
        new Set([
          ...(Array.isArray(ev.acknowledgedByUids) ? ev.acknowledgedByUids : []),
          ...(Array.isArray(ev.acknowledgedBy) ? ev.acknowledgedBy : []),
          ...(Array.isArray(liveFs?.acknowledgedBy) ? liveFs.acknowledgedBy : []),
        ])
      );
      const mergedAckEmails = Array.from(
        new Set([
          ...(Array.isArray(ev.acknowledgedByEmails) ? ev.acknowledgedByEmails : []),
          ...(Array.isArray(liveFs?.acknowledgedEmails) ? liveFs.acknowledgedEmails : []),
        ])
      );
      const normalizedModal = {
        id: ev.id || `broadcast_${ts}`,
        canonicalKey: ev.canonicalKey || `admin_broadcast_${ts}`,
        title: String(ev.title || "Admin Announcement").replace(/^🔔\s*/, "").trim() || "Admin Announcement",
        message: String(ev.body || ""),
        targetAudience: ev.targetAudience || "all",
        senderUid: ev.sourceUid || "",
        senderDeviceId: ev.sourceDeviceId || "",
        senderName: ev.sourceName || "Admin",
        senderEmail: ev.sourceEmail || "",
        timestamp: ts,
        acknowledgedBy: mergedAckBy,
        acknowledgedEmails: mergedAckEmails,
        acknowledgedAtByAccount: liveFs?.acknowledgedAtByAccount || null,
        acknowledgedDevices: Array.isArray(liveFs?.acknowledgedDevices)
          ? liveFs.acknowledgedDevices
          : [],
      };
      if (
        !shouldDisplayInAppBroadcast(normalizedModal, {
          uid: currentUid,
          email: currentEmail,
          deviceId,
          isAdmin,
          isRealAdmin,
          dismissedTs: getLatestDismissedTs(),
          userCreatedAt,
          installBaselineTs,
        })
      ) {
        return;
      }
      setBroadcastNotification((prev: any) => {
        if (prev && Number(prev.timestamp || 0) >= ts) return prev;
        return normalizedModal;
      });
    };

    window.addEventListener("buzzBroadcastEvent", handleCloudflareBroadcast);
    return () => {
      unsubBroadcast();
      window.removeEventListener("buzzBroadcastEvent", handleCloudflareBroadcast);
    };
  }, [user?.uid, user?.email, user?.metadata?.creationTime, isAdmin, isRealAdmin]);

  const handleDismissBroadcastNotification = (notifObj: any) => {
    const ts = Number(notifObj?.timestamp) || Date.now();
    const deviceId = getDeviceId();
    setDismissedBroadcastTime((prev) => Math.max(prev, ts));
    setBroadcastNotification(null);
    markNativeAlertHandled("broadcast", `admin_broadcast_${ts}`, ts);
    if (user?.uid) {
      const normEmail = normalizeAccountEmail(user.email);
      const accountSlug = getCanonicalAccountSlug(user.uid, normEmail);
      const identityTokens = getAccountIdentityTokens(user.uid, normEmail);

      localStorage.setItem(getDismissedBroadcastKey(user.uid, normEmail), ts.toString());
      localStorage.setItem(getLegacyUidDismissedBroadcastKey(user.uid), ts.toString());

      setDoc(
        doc(db, "settings", "admin_broadcast_notification"),
        {
          acknowledgedDevices: arrayUnion(deviceId),
          acknowledgedBy: arrayUnion(...identityTokens),
          ...(normEmail ? { acknowledgedEmails: arrayUnion(normEmail) } : {}),
          [`acknowledgedAtByAccount.${accountSlug}`]: ts,
        },
        { merge: true }
      ).catch(() => {});

      if (accountAckDocId) {
        setDoc(
          doc(db, "settings", accountAckDocId),
          {
            uid: user.uid,
            email: normEmail,
            broadcastAckTs: ts,
            updatedAt: Date.now(),
          },
          { merge: true }
        ).catch(() => {});
      }

      const bId = String(notifObj?.id || `broadcast_${ts}`).trim();
      acknowledgeCloudflareEvent({
        uid: user.uid,
        email: normEmail,
        kind: "broadcast",
        eventIds: [bId, `admin_broadcast_${ts}`, `broadcast_${ts}`],
        canonicalKeys: [`admin_broadcast_${ts}`],
        timestamp: ts,
      }).catch(() => {});
    }
  };

  // Real-time per-account acknowledgment listener (`settings/alert_acks_<accountSlug>`)
  // and Cloudflare WebSocket `buzzAccountAlertAcknowledged` listener:
  // When the user confirms/acknowledges an alert on 1 PC or 1 Phone, all other phones & laptops
  // signed into that SAME account immediately close the modal and suppress duplicate alerts.
  useEffect(() => {
    if (!user?.uid || !accountAckDocId) return;
    const currentUid = user.uid;
    const currentEmail = normalizeAccountEmail(user.email);
    const accountSlug = getCanonicalAccountSlug(currentUid, currentEmail);

    const applyAccountAckState = (data: Record<string, any>) => {
      if (!data || typeof data !== "object") return;

      const remoteBroadcastAckTs = Number(data.broadcastAckTs || 0);
      if (remoteBroadcastAckTs > 0) {
        const prevB = getStoredDismissedBroadcastTime(currentUid, currentEmail);
        if (remoteBroadcastAckTs > prevB) {
          localStorage.setItem(getDismissedBroadcastKey(currentUid, currentEmail), String(remoteBroadcastAckTs));
          localStorage.setItem(getLegacyUidDismissedBroadcastKey(currentUid), String(remoteBroadcastAckTs));
        }
        setDismissedBroadcastTime((prev) => Math.max(prev, remoteBroadcastAckTs));
        setBroadcastNotification((prev: any) =>
          prev && Number(prev.timestamp || 0) <= remoteBroadcastAckTs ? null : prev
        );
        recordLocalAccountAlertAck({
          uid: currentUid,
          email: currentEmail,
          kind: "broadcast",
          keys: [`admin_broadcast_${remoteBroadcastAckTs}`, `broadcast_${remoteBroadcastAckTs}`],
          timestamp: remoteBroadcastAckTs,
        });
      }

      const remoteSecurityAckTs = Number(data.securityAckTs || 0);
      const remoteSecurityIds = Array.isArray(data.securityAckIds)
        ? data.securityAckIds.map(String)
        : [];
      if (remoteSecurityAckTs > 0 || remoteSecurityIds.length > 0) {
        const prevS = getStoredDismissedSecurityTime(currentUid, currentEmail);
        if (remoteSecurityAckTs > prevS) {
          localStorage.setItem(getDismissedKey(currentUid, currentEmail), String(remoteSecurityAckTs));
          localStorage.setItem(getLegacyUidDismissedKey(currentUid), String(remoteSecurityAckTs));
        }
        if (remoteSecurityAckTs > 0) {
          setDismissedMessageTime((prev) => Math.max(prev, remoteSecurityAckTs));
        }
        const secKeys = remoteSecurityIds.flatMap((id: string) => [
          id,
          id.startsWith("security_alert_") ? id : `security_alert_${id}`,
        ]);
        recordLocalAccountAlertAck({
          uid: currentUid,
          email: currentEmail,
          kind: "security",
          keys: secKeys,
          timestamp: remoteSecurityAckTs || Date.now(),
        });
        setSecurityMessage((prev: any) => {
          if (!prev) return null;
          const prevTs = Number(prev.timestamp) || 0;
          const prevId = String(prev.alertId || prev.id || "");
          if (
            (remoteSecurityAckTs > 0 && prevTs <= remoteSecurityAckTs) ||
            (prevId && remoteSecurityIds.includes(prevId))
          ) {
            return null;
          }
          return prev;
        });
      }

      if (Array.isArray(data.dismissedConflictIds) && data.dismissedConflictIds.length > 0) {
        const cIds = data.dismissedConflictIds.map((x: any) => String(x || "").trim()).filter(Boolean);
        try {
          for (const k of [
            `dismissed_sync_conflict_ids_${currentUid}`,
            `dismissed_sync_conflict_ids_${accountSlug}`,
          ]) {
            const prev = JSON.parse(localStorage.getItem(k) || "[]");
            const next = Array.from(new Set([...(Array.isArray(prev) ? prev : []), ...cIds])).slice(-200);
            localStorage.setItem(k, JSON.stringify(next));
          }
        } catch {}
        recordLocalAccountAlertAck({
          uid: currentUid,
          email: currentEmail,
          kind: "conflict",
          keys: cIds.flatMap((id: string) => [id, `offline_conflict_${id}`]),
          timestamp: Number(data.updatedAt) || Date.now(),
        });
        const cSet = new Set(cIds);
        setOfflineConflictAlerts((prev) => prev.filter((c) => !cSet.has(c.id)));
      }

      const remoteBuyCostDate = String(data.buyCostAckDate || "").trim();
      const todayKey = getAppBusinessIsoDate();
      if (remoteBuyCostDate && remoteBuyCostDate === todayKey) {
        try {
          localStorage.setItem(`unset_buy_cost_modal_dismissed_${currentUid}_${todayKey}`, "true");
          localStorage.setItem(`unset_buy_cost_modal_dismissed_${accountSlug}_${todayKey}`, "true");
        } catch {}
        recordLocalAccountAlertAck({
          uid: currentUid,
          email: currentEmail,
          kind: "buy_cost_reminder",
          keys: [`unset_buy_cost_${todayKey}`],
          timestamp: Number(data.updatedAt) || Date.now(),
        });
        setBuyCostReminderDismissedToday(true);
      }
    };

    const unsubAckDoc = onSnapshot(
      doc(db, "settings", accountAckDocId),
      (snap) => {
        if (!snap.exists()) return;
        applyAccountAckState(snap.data() || {});
      },
      () => {}
    );

    const handleEdgeWsAck = (e: Event) => {
      const ack = (e as CustomEvent)?.detail;
      if (!ack) return;
      const kind = String(ack.kind || "").trim().toLowerCase();
      const ts = Number(ack.timestamp) || Date.now();
      const eIds: string[] = Array.isArray(ack.eventIds) ? ack.eventIds.map(String) : [];
      if (kind === "broadcast") {
        applyAccountAckState({ broadcastAckTs: ts, updatedAt: ts });
      } else if (kind === "security") {
        applyAccountAckState({ securityAckTs: ts, securityAckIds: eIds, updatedAt: ts });
      } else if (kind === "conflict") {
        applyAccountAckState({ dismissedConflictIds: eIds, updatedAt: ts });
      } else if (kind === "buy_cost_reminder") {
        applyAccountAckState({ buyCostAckDate: getAppBusinessIsoDate(), updatedAt: ts });
      }
    };

    window.addEventListener("buzzAccountAlertAcknowledged", handleEdgeWsAck);
    return () => {
      unsubAckDoc();
      window.removeEventListener("buzzAccountAlertAcknowledged", handleEdgeWsAck);
    };
  }, [user?.uid, user?.email, accountAckDocId]);

  // 2. Subscribe to both global_security_message and security_alerts so EVERY admin on OTHER devices receives ALL unacknowledged alerts + exact break-in count
  useEffect(() => {
    if (!user || !isRealAdmin) {
      setSecurityMessage(null);
      return;
    }

    const currentUid = user.uid;
    const currentEmail = normalizeAccountEmail(user.email);
    const currentDeviceId = getDeviceId();
    let latestGlobalDoc: any = null;
    let collectionAlertDocs: any[] = [];
    let globalSnapLoaded = false;
    let collectionSnapLoaded = false;

    const evaluateActiveAlert = (isInitialSnapshotPass: boolean) => {
      if (!isRealAdmin) {
        setSecurityMessage(null);
        return;
      }
      const dismissedTime = getStoredDismissedSecurityTime(currentUid, currentEmail);
      const cutoff = Date.now() - 86400000;

      // Gather all events from global_security_message.events + top-level global_security_message + security_alerts collection
      // and union `acknowledgedBy` + `acknowledgedEmails` across all sources so acknowledging on PC or Phone is always honored!
      const allEventsMap = new Map<string, any>();

      const mergeEventIntoMap = (rawEv: any, extraAckBy: any[] = [], extraAckEmails: any[] = [], extraAckAtMap: any = null) => {
        if (!rawEv) return;
        const ts = Number(rawEv.timestamp) || 0;
        const id = String(rawEv.alertId || rawEv.id || `ev_${ts}`);
        const prev = allEventsMap.get(id);
        const combinedAckBy = Array.from(
          new Set([
            ...(Array.isArray(prev?.acknowledgedBy) ? prev.acknowledgedBy : []),
            ...(Array.isArray(rawEv.acknowledgedBy) ? rawEv.acknowledgedBy : []),
            ...extraAckBy,
          ])
        );
        const combinedAckEmails = Array.from(
          new Set([
            ...(Array.isArray(prev?.acknowledgedEmails) ? prev.acknowledgedEmails : []),
            ...(Array.isArray(rawEv.acknowledgedEmails) ? rawEv.acknowledgedEmails : []),
            ...extraAckEmails,
          ])
        );
        const combinedAckAt = {
          ...(prev?.acknowledgedAtByAccount && typeof prev.acknowledgedAtByAccount === "object"
            ? prev.acknowledgedAtByAccount
            : {}),
          ...(rawEv?.acknowledgedAtByAccount && typeof rawEv.acknowledgedAtByAccount === "object"
            ? rawEv.acknowledgedAtByAccount
            : {}),
          ...(extraAckAtMap && typeof extraAckAtMap === "object" ? extraAckAtMap : {}),
        };
        allEventsMap.set(id, {
          ...(prev || {}),
          ...rawEv,
          id,
          alertId: id,
          deviceId: rawEv.deviceId || prev?.deviceId || latestGlobalDoc?.deviceId || "",
          acknowledgedBy: combinedAckBy,
          acknowledgedEmails: combinedAckEmails,
          acknowledgedAtByAccount: combinedAckAt,
        });
      };

      if (latestGlobalDoc) {
        const topAckBy = Array.isArray(latestGlobalDoc.acknowledgedBy)
          ? latestGlobalDoc.acknowledgedBy
          : [];
        const topAckEmails = Array.isArray(latestGlobalDoc.acknowledgedEmails)
          ? latestGlobalDoc.acknowledgedEmails
          : [];
        const topAckAt =
          latestGlobalDoc.acknowledgedAtByAccount &&
          typeof latestGlobalDoc.acknowledgedAtByAccount === "object"
            ? latestGlobalDoc.acknowledgedAtByAccount
            : null;

        if (Array.isArray(latestGlobalDoc.events) && latestGlobalDoc.events.length > 0) {
          latestGlobalDoc.events.forEach((ev: any) => {
            mergeEventIntoMap(ev, topAckBy, topAckEmails, topAckAt);
          });
        } else if (latestGlobalDoc.timestamp) {
          mergeEventIntoMap(latestGlobalDoc, topAckBy, topAckEmails, topAckAt);
        }
      }

      collectionAlertDocs.forEach((d: any) => {
        mergeEventIntoMap(d);
      });

      const recentEvents = Array.from(allEventsMap.values())
        .filter((item) => {
          const ts = Number(item?.timestamp) || 0;
          const itemEmail = String(item?.userEmail || "").trim().toLowerCase();
          const isSameUser =
            item.userUid === currentUid ||
            item.userId === currentUid ||
            (Boolean(currentEmail && itemEmail) && itemEmail === currentEmail);
          const isSameDevice =
            (Boolean(item.deviceId && currentDeviceId) &&
              String(item.deviceId) === String(currentDeviceId)) ||
            isLocalSecurityAlertTriggered(item.id || item.alertId);
          return ts > cutoff && !isSameUser && !isSameDevice;
        })
        .sort((a, b) => Number(a.timestamp) - Number(b.timestamp));

      const unreadEvents = recentEvents.filter((item) => {
        const ts = Number(item?.timestamp) || 0;
        const eId = String(item?.alertId || item?.id || "").trim();
        const cKey = eId.startsWith("security_alert_") ? eId : `security_alert_${eId}`;
        const acked =
          isAcknowledgedByAccount(
            item.acknowledgedBy,
            item.acknowledgedEmails,
            currentUid,
            currentEmail,
            item.acknowledgedAtByAccount,
            ts
          ) ||
          wasAccountAlertAcknowledged({
            uid: currentUid,
            email: currentEmail,
            kind: "security",
            id: eId,
            canonicalKey: cKey,
            timestamp: ts,
          });
        if (acked) {
          markNativeAlertHandled("security", eId, ts);
          markNativeAlertHandled("security", cKey, ts);
        }
        return !acked && ts > dismissedTime;
      });

      // In-app security modal only; OS push notifications come exclusively from the Cloudflare Server Hub
      if (isInitialSecurityPassRef.current || isInitialSnapshotPass) {
        if (globalSnapLoaded && collectionSnapLoaded) {
          isInitialSecurityPassRef.current = false;
        }
      }

      if (unreadEvents.length > 0) {
        const latestUnread = unreadEvents[unreadEvents.length - 1];
        // Count how many times this user broke into the Admin Panel across unread events (and 24h events)
        const sameUserUnread = unreadEvents.filter(
          (e) =>
            (e.userUid && e.userUid === latestUnread.userUid) ||
            (e.userEmail && e.userEmail === latestUnread.userEmail)
        );
        const computedBreachCount = Math.max(
          Number(latestUnread.breachCount) || 0,
          sameUserUnread.length,
          unreadEvents.length
        );

        const displayMessage =
          latestUnread.type === "pin_login_bypass"
            ? computedBreachCount > 1
              ? `⚠️ Security Warning! Non-Admin account "${
                  latestUnread.userName || "Anonymous"
                }" (${
                  latestUnread.userEmail || "No email"
                }) broke into the Admin Panel ${computedBreachCount} times using the security PIN.`
              : `⚠️ Security Warning! Non-Admin account "${
                  latestUnread.userName || "Anonymous"
                }" (${
                  latestUnread.userEmail || "No email"
                }) successfully logged into the Admin Panel using the security PIN (1 time).`
            : latestUnread.message;

        setSecurityMessage({
          ...latestUnread,
          message: displayMessage,
          breachCount: computedBreachCount,
          unreadEvents,
          events: latestGlobalDoc?.events || unreadEvents,
        });
      } else {
        setSecurityMessage(null);
      }
    };

    const docRef = doc(db, "settings", "global_security_message");
    const unsubGlobal = onSnapshot(
      docRef,
      (docSnap) => {
        const wasInitial = !globalSnapLoaded;
        globalSnapLoaded = true;
        latestGlobalDoc = docSnap.exists() ? docSnap.data() : null;
        evaluateActiveAlert(wasInitial);
      },
      (err) => {
        globalSnapLoaded = true;
        console.warn("Global security message listener error bypassed", err);
      }
    );

    const alertsQuery = query(
      collection(db, "security_alerts"),
      orderBy("timestamp", "desc"),
      limit(30)
    );
    const unsubAlerts = onSnapshot(
      alertsQuery,
      (snap) => {
        const wasInitial = !collectionSnapLoaded;
        collectionSnapLoaded = true;
        collectionAlertDocs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        evaluateActiveAlert(wasInitial);
      },
      (err) => {
        collectionSnapLoaded = true;
        console.warn("Security alerts overlay listener error bypassed", err);
      }
    );

    let wakeAlertTimer: ReturnType<typeof setTimeout> | null = null;
    const handleWakeOrOnline = () => {
      if (document.visibilityState === "visible" || navigator.onLine) {
        if (wakeAlertTimer) clearTimeout(wakeAlertTimer);
        wakeAlertTimer = setTimeout(() => {
          wakeAlertTimer = null;
          evaluateActiveAlert(false);
        }, 650);
      }
    };
    const handleCloudflareSecurityEvent = (event: Event) => {
      const ev = (event as CustomEvent)?.detail;
      if (!ev) return;
      const ts = Number(ev.timestamp || ev.cursor) || Date.now();
      const rawId = String(ev.id || ev.canonicalKey || `sec_${ts}`).trim();
      const cleanId = rawId.replace(/^security_alert_/, "");
      const syntheticDoc = {
        id: cleanId,
        alertId: cleanId,
        timestamp: ts,
        message: String(ev.body || ev.title || "Security Alert"),
        userUid: String(ev.sourceUid || ""),
        userEmail: String(ev.sourceEmail || ""),
        userName: String(ev.sourceName || ""),
        deviceId: String(ev.sourceDeviceId || ""),
        acknowledgedBy: Array.isArray(ev.acknowledgedByUids) ? ev.acknowledgedByUids : [],
        acknowledgedEmails: Array.isArray(ev.acknowledgedByEmails) ? ev.acknowledgedByEmails : [],
      };
      const existsIdx = collectionAlertDocs.findIndex(
        (d) => String(d?.id || d?.alertId || "") === cleanId
      );
      if (existsIdx === -1) {
        collectionAlertDocs = [syntheticDoc, ...collectionAlertDocs];
      }
      evaluateActiveAlert(false);
    };

    document.addEventListener("visibilitychange", handleWakeOrOnline);
    window.addEventListener("online", handleWakeOrOnline);
    window.addEventListener("focus", handleWakeOrOnline);
    window.addEventListener("appResumed", handleWakeOrOnline);
    window.addEventListener("buzzSecurityEvent", handleCloudflareSecurityEvent);

    return () => {
      if (wakeAlertTimer) clearTimeout(wakeAlertTimer);
      unsubGlobal();
      unsubAlerts();
      document.removeEventListener("visibilitychange", handleWakeOrOnline);
      window.removeEventListener("online", handleWakeOrOnline);
      window.removeEventListener("focus", handleWakeOrOnline);
      window.removeEventListener("appResumed", handleWakeOrOnline);
      window.removeEventListener("buzzSecurityEvent", handleCloudflareSecurityEvent);
    };
  }, [user?.uid, user?.email, isRealAdmin]);

  // Authoritative 24/7 Cloudflare Durable Object Notification Hub:
  // Real-time WebSocket push (<30ms) + instant offline-to-online reconnect catch-up (SINGLE delivery channel)
  useEffect(() => {
    if (loading || !user?.uid) return;
    const userIsAdmin = Boolean(isRealAdmin);
    const userCreatedAt = user?.metadata?.creationTime
      ? new Date(user.metadata.creationTime).getTime()
      : 0;
    const clientOptions = {
      isRealAdmin: Boolean(isRealAdmin),
      email: user.email || "",
      userCreatedAt,
    };
    const stopStream = startCloudflareEventStream(user.uid, userIsAdmin, clientOptions);

    const handleEdgeCatchUp = () => {
      if (typeof navigator !== "undefined" && !navigator.onLine) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      pullCloudflareEvents(user.uid, userIsAdmin, clientOptions).catch(() => {});
    };

    window.addEventListener("online", handleEdgeCatchUp);
    window.addEventListener("appResumed", handleEdgeCatchUp);
    document.addEventListener("visibilitychange", handleEdgeCatchUp);

    return () => {
      stopStream();
      window.removeEventListener("online", handleEdgeCatchUp);
      window.removeEventListener("appResumed", handleEdgeCatchUp);
      document.removeEventListener("visibilitychange", handleEdgeCatchUp);
    };
  }, [loading, user?.uid, user?.email, isAdmin, isRealAdmin]);

  // Web/PWA Service Worker Context Sync (for background pull from Cloudflare Server Hub only)
  useEffect(() => {
    ensureNotificationChannel().catch(() => {});
    if (!user) {
      if ("serviceWorker" in navigator) {
        navigator.serviceWorker
          .getRegistration()
          .then((reg) => {
            const targetSW = reg?.active || reg?.waiting || navigator.serviceWorker.controller;
            targetSW?.postMessage({ type: "CLEAR_NOTIFICATION_CONTEXT" });
          })
          .catch(() => {});
      }
      return;
    }

    const storageKey = `notifications_${user.uid}`;
    const notificationsEnabled = localStorage.getItem(storageKey) !== "false";
    try {
      const nativeExporter = (window as any).AndroidExporter;
      if (nativeExporter && typeof nativeExporter.setNotificationsEnabled === "function") {
        nativeExporter.setNotificationsEnabled(Boolean(notificationsEnabled));
      }
    } catch {}

    const syncContextToServiceWorker = async () => {
      // On native Android, BuzzRealtimeSyncService + BuzzNotificationWorker own background delivery;
      // keep Web Service Worker disabled on native so it never duplicates Android alerts.
      if (Capacitor.isNativePlatform()) return;
      if (!("serviceWorker" in navigator)) return;
      try {
        const reg =
          (await navigator.serviceWorker.getRegistration()) ||
          (await Promise.race([
            navigator.serviceWorker.ready,
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 2500)),
          ]));
        const targetSW = reg?.active || reg?.waiting || navigator.serviceWorker.controller;
        if (!targetSW) return;

        const { cursor: currentCursor } = getUnifiedEventCursor(user.uid);
        targetSW.postMessage({
          type: "SET_NOTIFICATION_CONTEXT",
          payload: {
            userUid: user.uid,
            userEmail: user.email || "",
            deviceId: getDeviceId(),
            isAdmin: Boolean(isAdmin),
            isRealAdmin: Boolean(isRealAdmin),
            notificationsEnabled: localStorage.getItem(storageKey) !== "false",
            lastCursor: currentCursor,
          },
        });
      } catch {}
    };

    syncContextToServiceWorker();

    if (!Capacitor.isNativePlatform() && "serviceWorker" in navigator) {
      navigator.serviceWorker.ready
        .then((reg: any) => {
          syncContextToServiceWorker();
          if (reg && reg.periodicSync && typeof reg.periodicSync.register === "function") {
            reg.periodicSync
              .register("buzz-pos-bg-notifications", { minInterval: 60 * 1000 })
              .catch(() => {});
          }
        })
        .catch(() => {});
    }

    const handleVisChange = () => {
      syncContextToServiceWorker();
    };
    const handleNotifSettingChanged = (e: Event) => {
      const enabled = (e as CustomEvent<{ enabled?: boolean }>)?.detail?.enabled;
      const isEnabled =
        enabled !== undefined ? Boolean(enabled) : localStorage.getItem(storageKey) !== "false";
      try {
        const nativeExporter = (window as any).AndroidExporter;
        if (nativeExporter && typeof nativeExporter.setNotificationsEnabled === "function") {
          nativeExporter.setNotificationsEnabled(isEnabled);
        }
      } catch {}
      syncContextToServiceWorker();
      if (isEnabled && user?.uid) {
        pullCloudflareEvents(user.uid, Boolean(isAdmin || isRealAdmin), {
          isRealAdmin: Boolean(isRealAdmin),
          email: user.email || "",
        }).catch(() => {});
      }
    };
    document.addEventListener("visibilitychange", handleVisChange);
    window.addEventListener("notificationsSettingChanged", handleNotifSettingChanged);
    if (!Capacitor.isNativePlatform() && "serviceWorker" in navigator) {
      navigator.serviceWorker.addEventListener("controllerchange", syncContextToServiceWorker);
    }

    return () => {
      document.removeEventListener("visibilitychange", handleVisChange);
      window.removeEventListener("notificationsSettingChanged", handleNotifSettingChanged);
      if (!Capacitor.isNativePlatform() && "serviceWorker" in navigator) {
        navigator.serviceWorker.removeEventListener("controllerchange", syncContextToServiceWorker);
      }
    };
  }, [user?.uid, user?.email, isAdmin, isRealAdmin]);

  useEffect(() => {
    const getStorageKey = (key: string) => (user ? `${key}_${user.uid}` : key);
    let wakeLockSentinel: any = null;

    const updateWakeLock = async () => {
      try {
        const shouldKeepOn =
          localStorage.getItem(getStorageKey("keepScreenOn")) === "true";
        if (shouldKeepOn) {
          // Native Capacitor keep-awake
          try {
            await KeepAwake.keepAwake();
          } catch (nativeErr) {
            console.debug("Native KeepAwake failed:", nativeErr);
          }

          // Web Wake Lock fallback
          if ("wakeLock" in navigator) {
            try {
              if (!wakeLockSentinel) {
                wakeLockSentinel = await navigator.wakeLock.request("screen");
              }
            } catch (webErr: any) {
              const msg = String(webErr?.message || webErr);
              if (!msg.includes("permissions policy") && !msg.includes("disallowed")) {
                console.warn("Web WakeLock request failed:", webErr);
              } else {
                console.debug("Web WakeLock request failed (expected in sandbox):", webErr);
              }
            }
          }
        } else {
          // Native release
          try {
            await KeepAwake.allowSleep();
          } catch (nativeErr) {
            console.debug("Native allowSleep failed:", nativeErr);
          }

          // Web release
          if (wakeLockSentinel) {
            try {
              await wakeLockSentinel.release();
              wakeLockSentinel = null;
            } catch (webErr) {
              console.debug("Web WakeLock release failed:", webErr);
            }
          }
        }
      } catch (e) {
        console.debug("Update wake lock error:", e);
      }
    };

    const handleVisibilityChange = async () => {
      const shouldKeepOn =
        localStorage.getItem(getStorageKey("keepScreenOn")) === "true";
      if (shouldKeepOn && document.visibilityState === "visible") {
        if ("wakeLock" in navigator && !wakeLockSentinel) {
          try {
            wakeLockSentinel = await navigator.wakeLock.request("screen");
          } catch (err: any) {
            const msg = String(err?.message || err);
            if (!msg.includes("permissions policy") && !msg.includes("disallowed")) {
              console.warn("Re-requesting web WakeLock failed:", err);
            } else {
              console.debug("Re-requesting web WakeLock failed (expected in sandbox):", err);
            }
          }
        }
      }
    };

    updateWakeLock();
    window.addEventListener("keepScreenOnChanged", updateWakeLock);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    // Request notification permission initially (and on first user interaction for installed PWAs,
    // since modern browsers block Notification.requestPermission() outside a user gesture).
    const requestPermissions = async () => {
      try {
        const enabled = localStorage.getItem(getStorageKey("notifications")) !== "false";
        if (!enabled) return;
        if (Capacitor.isNativePlatform()) {
          const { display } = await LocalNotifications.checkPermissions();
          if (display !== "granted") {
            await LocalNotifications.requestPermissions();
          }
        } else if (
          "Notification" in window &&
          Notification.permission === "default"
        ) {
          await Notification.requestPermission().catch(() => {});
        }
      } catch (e) {
        console.warn("Initial notification permission request failed:", e);
      }
    };
    requestPermissions();

    const handleFirstGesturePermission = () => {
      if (
        !Capacitor.isNativePlatform() &&
        "Notification" in window &&
        Notification.permission === "default" &&
        localStorage.getItem(getStorageKey("notifications")) !== "false"
      ) {
        Notification.requestPermission().catch(() => {});
      }
    };
    window.addEventListener("pointerdown", handleFirstGesturePermission, { once: true });

    return () => {
      KeepAwake.allowSleep().catch(() => {});
      if (wakeLockSentinel) {
        wakeLockSentinel.release().catch(() => {});
      }
      window.removeEventListener("keepScreenOnChanged", updateWakeLock);
      window.removeEventListener("pointerdown", handleFirstGesturePermission);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [user]);

  const navigate = useNavigate();
  const { products, allProducts, loading: productsLoading } = useGlobalProducts();
  const { loading: billsLoading } = useGlobalBills();
  const [maxSplashReached, setMaxSplashReached] = useState(false);
  const [imagesPreloaded, setImagesPreloaded] = useState(false);
  const hasHiddenNativeSplashRef = useRef(false);
  const [overdueUnsetBuyCostProducts, setOverdueUnsetBuyCostProducts] = useState<Product[]>([]);
  const [buyCostReminderDismissedToday, setBuyCostReminderDismissedToday] = useState(false);

  // Daily Admin Notification & Reminder for products without a Buy Cost after 24 hours (1 day)
  useEffect(() => {
    if (!user || productsLoading) return;

    const evaluateUnsetBuyCostReminders = () => {
      // Only permanent Real Administrators should ever receive Buy Cost notifications or reminder modals
      const hasAdminAccess = Boolean(isRealAdmin);

      if (!hasAdminAccess) {
        setOverdueUnsetBuyCostProducts([]);
        return;
      }

      const deletedIds = getDeletedProductIds();
      const deletedNames = getDeletedProductNames();
      const rawCatalogList = allProducts && allProducts.length > 0 ? allProducts : products;
      const catalogList = (rawCatalogList || []).filter(
        (p) =>
          p &&
          p.id &&
          !deletedIds.has(String(p.id)) &&
          !deletedNames.has(String(p.name || "").toLowerCase().trim())
      );
      if (catalogList.length === 0) {
        setOverdueUnsetBuyCostProducts([]);
        return;
      }

      const now = Date.now();
      const ONE_DAY_MS = 24 * 60 * 60 * 1000;
      const firstSeenStorageKey = "unset_buy_cost_first_seen_v1";
      let firstSeenMap: Record<string, number> = {};
      try {
        const raw = localStorage.getItem(firstSeenStorageKey);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === "object") {
            firstSeenMap = parsed;
          }
        }
      } catch {}

      let hasTriggeringOverdueProduct = false;
      const allUnsetList: Product[] = [];

      for (const p of catalogList) {
        if (!p || !p.id) continue;
        const effectiveCost = getEffectiveProductCost(p);
        if (effectiveCost > 0) {
          continue;
        }

        allUnsetList.push(p);

        const batchAddedAt =
          Array.isArray(p.stockBatches) && p.stockBatches.length > 0
            ? Number(p.stockBatches[0]?.addedAt) || 0
            : 0;
        const explicitCreatedTime = Number(p.createdAt) || batchAddedAt || 0;

        // Pre-existing catalog products without a createdAt timestamp are older than 24h.
        if (explicitCreatedTime <= 0 || now - explicitCreatedTime >= ONE_DAY_MS) {
          hasTriggeringOverdueProduct = true;
        }
      }

      const overdueList: Product[] = hasTriggeringOverdueProduct ? allUnsetList : [];

      setOverdueUnsetBuyCostProducts((prev) => {
        if (
          prev.length === overdueList.length &&
          prev.every((item, idx) => item.id === overdueList[idx]?.id)
        ) {
          return prev;
        }
        return overdueList;
      });

      const todayKey = getAppBusinessIsoDate(now);
      const accountSlug = getCanonicalAccountSlug(user.uid, user.email);
      const modalDismissKey = `unset_buy_cost_modal_dismissed_${user.uid}_${todayKey}`;
      const slugDismissKey = `unset_buy_cost_modal_dismissed_${accountSlug}_${todayKey}`;
      const isDismissed =
        localStorage.getItem(modalDismissKey) === "true" ||
        localStorage.getItem(slugDismissKey) === "true" ||
        wasAccountAlertAcknowledged({
          uid: user.uid,
          email: user.email,
          kind: "buy_cost_reminder",
          canonicalKey: `unset_buy_cost_${todayKey}`,
        });
      setBuyCostReminderDismissedToday((prev) => (prev === isDismissed ? prev : isDismissed));

      // OS push notification for missing buy costs is generated & delivered once per day by the Cloudflare Server Hub.
      // This hook maintains only the in-app reminder banner state.
    };

    let visBuyCostTimer: ReturnType<typeof setTimeout> | null = null;
    const handleVisBuyCost = () => {
      if (document.visibilityState !== "visible") return;
      if (visBuyCostTimer) clearTimeout(visBuyCostTimer);
      visBuyCostTimer = setTimeout(() => {
        visBuyCostTimer = null;
        evaluateUnsetBuyCostReminders();
      }, 850);
    };

    evaluateUnsetBuyCostReminders();
    const interval = setInterval(evaluateUnsetBuyCostReminders, 60 * 1000);
    window.addEventListener("adminProductBuyPricesUpdated", evaluateUnsetBuyCostReminders);
    window.addEventListener("adminAuthChanged", evaluateUnsetBuyCostReminders);
    document.addEventListener("visibilitychange", handleVisBuyCost);

    return () => {
      if (visBuyCostTimer) clearTimeout(visBuyCostTimer);
      clearInterval(interval);
      window.removeEventListener("adminProductBuyPricesUpdated", evaluateUnsetBuyCostReminders);
      window.removeEventListener("adminAuthChanged", evaluateUnsetBuyCostReminders);
      document.removeEventListener("visibilitychange", handleVisBuyCost);
    };
  }, [user, isAdmin, isRealAdmin, products, allProducts, productsLoading]);

  const handleDismissBuyCostReminderToday = () => {
    if (!user) return;
    const todayKey = getAppBusinessIsoDate();
    const normEmail = normalizeAccountEmail(user.email);
    const accountSlug = getCanonicalAccountSlug(user.uid, normEmail);
    const modalDismissKey = `unset_buy_cost_modal_dismissed_${user.uid}_${todayKey}`;
    const slugDismissKey = `unset_buy_cost_modal_dismissed_${accountSlug}_${todayKey}`;
    try {
      localStorage.setItem(modalDismissKey, "true");
      localStorage.setItem(slugDismissKey, "true");
    } catch {}
    setBuyCostReminderDismissedToday(true);

    if (accountAckDocId) {
      setDoc(
        doc(db, "settings", accountAckDocId),
        {
          uid: user.uid,
          email: normEmail,
          buyCostAckDate: todayKey,
          updatedAt: Date.now(),
        },
        { merge: true }
      ).catch(() => {});
    }

    acknowledgeCloudflareEvent({
      uid: user.uid,
      email: normEmail,
      kind: "buy_cost_reminder",
      eventIds: [`unset_buy_cost_${todayKey}`],
      canonicalKeys: [`unset_buy_cost_${todayKey}`],
      timestamp: Date.now(),
    }).catch(() => {});
  };

  const handleOpenAdminBuyCostSetup = () => {
    handleDismissBuyCostReminderToday();
    navigate("/admin?view=costs&filter=unset");
    setTimeout(() => {
      window.dispatchEvent(new Event("openAdminBuyCosts"));
    }, 60);
  };

  // Intercept Android hardware back button for global overlays (security alerts, conflicts, broadcasts, buy-cost reminder, optional update)
  useEffect(() => {
    const hasOpenOverlay =
      Boolean(
        securityMessage && securityMessage.timestamp > dismissedMessageTime
      ) ||
      offlineConflictAlerts.length > 0 ||
      Boolean(
        broadcastNotification &&
          broadcastNotification.timestamp > dismissedBroadcastTime
      ) ||
      (overdueUnsetBuyCostProducts.length > 0 && !buyCostReminderDismissedToday) ||
      Boolean(
        isOutdated &&
          latestRelease &&
          (!passedThisSession || !canPassUpdate) &&
          canPassUpdate &&
          !downloadState.isDownloading
      );

    if (!hasOpenOverlay) return;

    const handleAndroidBack = (e: Event) => {
      if (securityMessage && securityMessage.timestamp > dismissedMessageTime) {
        e.preventDefault();
        handleDismissSecurityMessage(securityMessage);
      } else if (offlineConflictAlerts.length > 0) {
        e.preventDefault();
        if (!isRetryingConflicts) dismissTopConflictAlert();
      } else if (
        broadcastNotification &&
        broadcastNotification.timestamp > dismissedBroadcastTime
      ) {
        e.preventDefault();
        handleDismissBroadcastNotification(broadcastNotification);
      } else if (
        overdueUnsetBuyCostProducts.length > 0 &&
        !buyCostReminderDismissedToday
      ) {
        e.preventDefault();
        handleDismissBuyCostReminderToday();
      } else if (
        isOutdated &&
        latestRelease &&
        !passedThisSession &&
        canPassUpdate &&
        !downloadState.isDownloading
      ) {
        e.preventDefault();
        passUpdateThisTime();
      }
    };

    window.addEventListener("androidBackPress", handleAndroidBack);
    return () => window.removeEventListener("androidBackPress", handleAndroidBack);
  }, [
    securityMessage,
    dismissedMessageTime,
    offlineConflictAlerts,
    isRetryingConflicts,
    broadcastNotification,
    dismissedBroadcastTime,
    overdueUnsetBuyCostProducts,
    buyCostReminderDismissedToday,
    isOutdated,
    latestRelease,
    passedThisSession,
    canPassUpdate,
    downloadState.isDownloading,
  ]);

  // Safety max timeout so slow networks or offline startup never hold the native Android splash screen indefinitely:
  // - When online, allow up to 2,200ms for Firestore products + bills + salesCount sort to finish behind the native Android splash screen.
  // - When offline, load from SQLite/localStorage and dismiss after 450ms.
  useEffect(() => {
    const onlineOnMount = typeof navigator === "undefined" ? true : navigator.onLine;
    const timeoutMs = onlineOnMount ? 2200 : 450;
    const maxTimer = setTimeout(() => setMaxSplashReached(true), timeoutMs);
    return () => {
      clearTimeout(maxTimer);
    };
  }, []);

  // Mark initial view painted two animation frames after Auth + data settle (and preload Login logo when logged out)
  // so the WebView frame buffer is 100% committed behind the native splash screen before dismissal.
  useEffect(() => {
    if (loading) return;
    if (user && (productsLoading || billsLoading)) return;

    let cancelled = false;
    let raf1 = 0;
    let raf2 = 0;

    const commitReadyAfterDoubleRaf = () => {
      if (cancelled) return;
      raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => {
          if (!cancelled) {
            setImagesPreloaded(true);
          }
        });
      });
    };

    if (!user && typeof Image !== "undefined") {
      const loginLogo = new Image();
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        commitReadyAfterDoubleRaf();
      };
      loginLogo.onload = done;
      loginLogo.onerror = done;
      loginLogo.src = "/pwa-192x192.png";
      if (loginLogo.complete) {
        done();
      } else {
        setTimeout(done, 120);
      }
    } else {
      commitReadyAfterDoubleRaf();
    }

    return () => {
      cancelled = true;
      if (raf1) cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
    };
  }, [loading, user, productsLoading, billsLoading]);

  const allAssetsReady =
    !loading &&
    imagesPreloaded &&
    (!user || (!productsLoading && !billsLoading));

  // Hide the real native Capacitor Android splash screen strictly ONCE when the initial view is painted (or safety timeout reached)
  useEffect(() => {
    if (!allAssetsReady && !maxSplashReached) return;
    if (hasHiddenNativeSplashRef.current) return;
    hasHiddenNativeSplashRef.current = true;
    if (Capacitor.isNativePlatform()) {
      SplashScreen.hide({ fadeOutDuration: 0 }).catch(() => {});
    }
  }, [allAssetsReady, maxSplashReached]);

  const effectivePerformanceMode = Boolean(user && performanceMode);

  return (
    <MotionConfig
      reducedMotion={effectivePerformanceMode ? "always" : "never"}
      transition={effectivePerformanceMode ? { duration: 0, type: "tween" } : undefined}
    >
      <InAppNotificationBanner performanceMode={effectivePerformanceMode} />
      {!loading && !user ? (
        <div className="flex-1 overflow-y-auto relative z-10 w-full min-h-0">
          <Login />
        </div>
      ) : user ? (
        <>
          {/* Refined Offline & Queue Sync Status Pill */}
          <AnimatePresence mode="wait">
            {!isOnline ? (
              <motion.div
                key="offline-status-banner"
                initial={{ opacity: 0, y: -24, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -20, scale: 0.96 }}
                transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
                className="fixed left-1/2 -translate-x-1/2 z-[75] pointer-events-none select-none"
                style={{ top: "calc(0.55rem + env(safe-area-inset-top))" }}
              >
                <div className="flex items-center gap-2.5 pl-2 pr-3.5 py-1.5 bg-slate-900/95 dark:bg-[#0d1324]/95 text-slate-100 rounded-2xl text-xs font-bold tracking-tight shadow-2xl shadow-black/30 backdrop-blur-xl border border-amber-500/35">
                  <div className="w-6 h-6 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-400 flex items-center justify-center shrink-0">
                    <WifiOff size={13} />
                  </div>
                  <div className="flex items-center gap-1.5 whitespace-nowrap">
                    <span className="text-white font-extrabold text-[11.5px]">Offline</span>
                    <span className="text-slate-500">·</span>
                    <span className="text-amber-300/95 font-semibold text-[11px] font-mono tabular-nums">
                      {offlineQueueCount > 0
                        ? `${offlineQueueCount} ${offlineQueueCount === 1 ? "bill" : "bills"} queued`
                        : "Local queue ready"}
                    </span>
                  </div>
                </div>
              </motion.div>
            ) : isSyncingOffline && offlineQueueCount > 0 ? (
              <motion.div
                key="syncing-status-banner"
                initial={{ opacity: 0, y: -24, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -20, scale: 0.96 }}
                transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
                className="fixed left-1/2 -translate-x-1/2 z-[75] pointer-events-none select-none"
                style={{ top: "calc(0.55rem + env(safe-area-inset-top))" }}
              >
                <div className="flex items-center gap-2.5 pl-2 pr-3.5 py-1.5 bg-slate-900/95 dark:bg-[#0d1324]/95 text-slate-100 rounded-2xl text-xs font-bold tracking-tight shadow-2xl shadow-black/30 backdrop-blur-xl border border-indigo-500/35">
                  <div className="w-6 h-6 rounded-xl bg-indigo-500/15 border border-indigo-500/30 text-indigo-400 flex items-center justify-center shrink-0">
                    <RefreshCw size={13} className="animate-spin" />
                  </div>
                  <span className="text-indigo-200 font-semibold text-[11px] whitespace-nowrap">
                    Validating {offlineQueueCount} offline {offlineQueueCount === 1 ? "bill" : "bills"}...
                  </span>
                </div>
              </motion.div>
            ) : null}
          </AnimatePresence>

          <div
            id="app-scroll-container"
            className="flex-1 overflow-y-auto overflow-x-hidden relative z-10 w-full min-h-0"
            style={{
              paddingTop: "env(safe-area-inset-top)",
              paddingBottom: "calc(5.5rem + env(safe-area-inset-bottom))",
            }}
          >
            <AnimatedRoutes performanceMode={effectivePerformanceMode} />
          </div>
          <BottomNav />
        </>
      ) : null}

      {/* Global Security Warning Modal Overlay */}
      <AnimatePresence>
        {securityMessage &&
          securityMessage.timestamp > dismissedMessageTime && (
            <div className="fixed inset-0 z-[999] flex items-center justify-center p-4">
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => handleDismissSecurityMessage(securityMessage)}
                className="absolute inset-0 bg-slate-950/70 backdrop-blur-md"
              />
              <motion.div
                initial={{ scale: 0.9, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 0.9, opacity: 0 }}
                className="bg-white/95 dark:bg-slate-900/95 backdrop-blur-xl border-2 border-red-500/80 w-full max-w-sm rounded-[2.5rem] p-6 relative z-10 shadow-2xl text-center"
              >
                <div className="w-16 h-16 bg-red-500/10 dark:bg-red-500/20 rounded-2xl flex items-center justify-center text-red-500 mx-auto mb-3 border border-red-500/20">
                  <AlertOctagon size={32} />
                </div>
                <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-red-500/15 dark:bg-red-500/25 border border-red-500/30 text-red-600 dark:text-red-300 text-[11px] font-black uppercase tracking-wider mb-2">
                  <span>
                    🔓 Broke Into Admin Panel:{" "}
                    {Math.max(1, Number(securityMessage.breachCount) || 1)}{" "}
                    {Math.max(1, Number(securityMessage.breachCount) || 1) === 1
                      ? "Time"
                      : "Times"}
                  </span>
                </div>
                <h3 className="text-xl font-black text-slate-950 dark:text-white mb-2">
                  🚨 Security Alert
                </h3>
                <p className="text-sm text-red-600 dark:text-red-400 font-bold mb-4 leading-relaxed bg-red-500/5 dark:bg-red-500/5 p-4 rounded-2xl border border-red-500/10">
                  {securityMessage.message}
                </p>
                <p className="text-[10px] text-slate-400 dark:text-slate-500 mb-6 font-bold uppercase tracking-widest">
                  Latest Timestamp:{" "}
                  {formatDateToDMY(securityMessage.timestamp)} -{" "}
                  {new Date(securityMessage.timestamp).toLocaleTimeString()}
                </p>
                <button
                  onClick={() => handleDismissSecurityMessage(securityMessage)}
                  className="w-full py-3.5 bg-red-600 hover:bg-red-700 active:scale-95 text-white font-black rounded-2xl text-xs shadow-lg shadow-red-600/20 transition-all outline-none cursor-pointer"
                >
                  Acknowledge Alert
                </button>
              </motion.div>
            </div>
          )}
      </AnimatePresence>

      {/* Admin Broadcast Notification Modal Overlay */}
      <AnimatePresence>
        {broadcastNotification &&
          broadcastNotification.timestamp > dismissedBroadcastTime && (
            <div className="fixed inset-0 z-[998] flex items-center justify-center p-4">
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => handleDismissBroadcastNotification(broadcastNotification)}
                className="absolute inset-0 bg-slate-950/70 backdrop-blur-md"
              />
              <motion.div
                initial={{ scale: 0.9, opacity: 0, y: 12 }}
                animate={{ scale: 1, opacity: 1, y: 0 }}
                exit={{ scale: 0.9, opacity: 0, y: 12 }}
                className="bg-white/95 dark:bg-slate-900/95 backdrop-blur-xl border-2 border-violet-500/75 w-full max-w-sm rounded-[2.5rem] p-6 relative z-10 shadow-2xl text-center"
              >
                <div className="w-16 h-16 bg-violet-500/10 dark:bg-violet-500/20 rounded-2xl flex items-center justify-center text-violet-600 dark:text-violet-400 mx-auto mb-3 border border-violet-500/20">
                  <Bell size={30} />
                </div>
                <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-violet-500/10 text-violet-600 dark:text-violet-300 text-[10px] font-black uppercase tracking-wider mb-2">
                  <span>
                    {broadcastNotification.targetAudience === "admins"
                      ? "Admins Only"
                      : broadcastNotification.targetAudience === "users"
                      ? "User Notice"
                      : "Broadcast to All"}
                  </span>
                </div>
                <h3 className="text-xl font-black text-slate-950 dark:text-white mb-2">
                  {broadcastNotification.title || "Admin Announcement"}
                </h3>
                <p className="text-sm text-slate-700 dark:text-slate-200 font-semibold mb-4 leading-relaxed bg-violet-500/5 dark:bg-violet-500/10 p-4 rounded-2xl border border-violet-500/15 whitespace-pre-wrap">
                  {broadcastNotification.message}
                </p>
                <p className="text-[10px] text-slate-400 dark:text-slate-500 mb-5 font-bold uppercase tracking-widest">
                  From {broadcastNotification.senderName || "Admin"} •{" "}
                  {formatDateToDMY(broadcastNotification.timestamp)}{" "}
                  {new Date(broadcastNotification.timestamp).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </p>
                <button
                  onClick={() => handleDismissBroadcastNotification(broadcastNotification)}
                  className="w-full py-3.5 bg-violet-600 hover:bg-violet-700 active:scale-95 text-white font-black rounded-2xl text-xs shadow-lg shadow-violet-600/20 transition-all outline-none cursor-pointer"
                >
                  Got It
                </button>
              </motion.div>
            </div>
          )}
      </AnimatePresence>

      {/* Offline Bill Sync Conflict Error Modal (shown when an offline bill fails validation upon reconnecting) */}
      <AnimatePresence>
        {offlineConflictAlerts.length > 0 && (
          <div className="fixed inset-0 z-[999] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => {
                dismissTopConflictAlert();
              }}
              className="absolute inset-0 bg-slate-950/75 backdrop-blur-md"
            />
            {(() => {
              const activeConflict = offlineConflictAlerts[0];
              return (
                <motion.div
                  key={activeConflict.id}
                  initial={{ scale: 0.94, opacity: 0, y: 12 }}
                  animate={{ scale: 1, opacity: 1, y: 0 }}
                  exit={{ scale: 0.94, opacity: 0, y: 12 }}
                  transition={{ type: "spring", stiffness: 400, damping: 28, mass: 0.7 }}
                  className="bg-white dark:bg-[#0c1222] border border-rose-500/40 w-full max-w-sm rounded-[28px] p-5 relative z-10 shadow-2xl"
                >
                  <div className="flex items-center justify-between gap-3 mb-3.5">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-11 h-11 bg-rose-500/15 border border-rose-500/25 rounded-2xl flex items-center justify-center text-rose-500 shrink-0">
                        <AlertTriangle size={22} />
                      </div>
                      <div className="min-w-0">
                        <h3 className="text-base font-extrabold text-slate-900 dark:text-white tracking-tight leading-tight">
                          Offline Bill Conflict
                        </h3>
                        <p className="text-xs text-rose-600 dark:text-rose-400 font-semibold mt-0.5">
                          Bill #{activeConflict.billId.slice(-5)} · ₹{formatPrice(activeConflict.total)}
                        </p>
                      </div>
                    </div>
                    {offlineConflictAlerts.length > 1 && (
                      <span className="px-2.5 py-1 rounded-full bg-rose-500/15 text-rose-600 dark:text-rose-300 border border-rose-500/25 text-[10px] font-extrabold uppercase tracking-wider shrink-0">
                        {offlineConflictAlerts.length} bills
                      </span>
                    )}
                  </div>

                  <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed mb-3.5">
                    This bill was created while you were offline, but an online user already billed the remaining stock before your device reconnected.
                  </p>

                  <div className="rounded-2xl bg-rose-500/5 dark:bg-rose-500/10 border border-rose-500/20 p-3 space-y-2 mb-4">
                    <div className="text-[10.5px] font-bold uppercase tracking-wider text-rose-600 dark:text-rose-300">
                      Out-of-Stock Discrepancies
                    </div>
                    {(activeConflict.conflictingItems || activeConflict.conflicts || []).map((item, idx) => (
                      <div
                        key={`${item.productId}_${idx}`}
                        className="flex items-center justify-between gap-2 text-xs border-t border-rose-500/15 pt-1.5 first:border-t-0 first:pt-0"
                      >
                        <span className="font-bold text-slate-800 dark:text-slate-100 truncate">
                          {item.name || item.productName}
                        </span>
                        <span className="font-mono text-[11px] text-rose-600 dark:text-rose-300 font-bold shrink-0">
                          Billed {item.requestedQty} · {item.availableStock} left
                        </span>
                      </div>
                    ))}
                  </div>

                  <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug mb-4">
                    If stock has been replenished, tap <span className="font-bold text-slate-700 dark:text-slate-200">Retry All</span> to re-submit all queued and conflicted bills.
                  </p>

                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      disabled={isRetryingConflicts}
                      onClick={() => {
                dismissTopConflictAlert();
              }}
                      className="h-11 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800/90 dark:hover:bg-slate-700 active:scale-95 text-slate-700 dark:text-slate-200 font-bold rounded-xl text-xs border border-slate-200/80 dark:border-slate-700/70 transition-all cursor-pointer disabled:opacity-50"
                    >
                      Understood
                    </button>
                    <button
                      type="button"
                      disabled={isRetryingConflicts}
                      onClick={handleRetryAllOfflineBills}
                      className="h-11 bg-indigo-600 hover:bg-indigo-500 active:scale-95 text-white font-bold rounded-xl text-xs shadow-md shadow-indigo-600/25 transition-all flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                    >
                      <RefreshCw
                        size={14}
                        className={isRetryingConflicts ? "animate-spin" : ""}
                      />
                      <span>{isRetryingConflicts ? "Retrying..." : "Retry All"}</span>
                    </button>
                  </div>
                </motion.div>
              );
            })()}
          </div>
        )}
      </AnimatePresence>

      {/* Daily Admin Reminder Modal for Products Missing Buy Cost (>24h) */}
      <AnimatePresence>
        {overdueUnsetBuyCostProducts.length > 0 && !buyCostReminderDismissedToday && (
          <div className="fixed inset-0 z-[997] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={handleDismissBuyCostReminderToday}
              className="absolute inset-0 bg-slate-950/70 backdrop-blur-md"
            />
            <motion.div
              initial={{ scale: 0.92, opacity: 0, y: 12 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.92, opacity: 0, y: 12 }}
              transition={{ type: "spring", stiffness: 380, damping: 28, mass: 0.7 }}
              className="bg-white dark:bg-[#0c1222] border border-amber-500/40 w-full max-w-sm rounded-[28px] p-5 relative z-10 shadow-2xl"
            >
              <div className="flex items-center gap-3 mb-3.5">
                <div className="w-11 h-11 bg-amber-500/15 border border-amber-500/30 rounded-2xl flex items-center justify-center text-amber-500 shrink-0">
                  <IndianRupee size={22} />
                </div>
                <div className="min-w-0">
                  <span className="inline-block px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-600 dark:text-amber-300 text-[10px] font-extrabold uppercase tracking-wider mb-0.5">
                    Daily Admin Reminder
                  </span>
                  <h3 className="text-base font-extrabold text-slate-900 dark:text-white tracking-tight leading-tight">
                    {overdueUnsetBuyCostProducts.length === 1
                      ? "1 Product Needs Buy Cost"
                      : `${overdueUnsetBuyCostProducts.length} Products Need Buy Cost`}
                  </h3>
                </div>
              </div>

              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed mb-3.5">
                These products were added over 24 hours ago without a buy cost. Once you set their buy price, all previous and future bills with these items will automatically calculate profit.
              </p>

              <div className="rounded-2xl bg-amber-500/5 dark:bg-amber-500/10 border border-amber-500/20 p-3 space-y-1.5 mb-4 max-h-48 overflow-y-auto overscroll-contain">
                {overdueUnsetBuyCostProducts.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-2 text-xs border-t border-amber-500/15 pt-1.5 first:border-t-0 first:pt-0"
                  >
                    <span className="font-bold text-slate-800 dark:text-slate-100 truncate">
                      {item.name}
                    </span>
                    <span className="font-mono text-[11px] text-amber-600 dark:text-amber-300 font-bold shrink-0">
                      Sell ₹{formatPrice(item.price)} · No buy cost
                    </span>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={handleDismissBuyCostReminderToday}
                  className="h-11 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800/90 dark:hover:bg-slate-700 active:scale-95 text-slate-700 dark:text-slate-200 font-bold rounded-xl text-xs border border-slate-200/80 dark:border-slate-700/70 transition-all cursor-pointer"
                >
                  Remind Tomorrow
                </button>
                <button
                  type="button"
                  onClick={handleOpenAdminBuyCostSetup}
                  className="h-11 bg-amber-500 hover:bg-amber-400 active:scale-95 text-slate-950 font-extrabold rounded-xl text-xs shadow-md shadow-amber-500/20 transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <IndianRupee size={14} strokeWidth={2.5} />
                  <span>Set Buy Prices</span>
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* App Update In-App Modal & 3-Day Grace / Mandatory Lock Screen */}
      <AnimatePresence>
        {isOutdated && latestRelease && (!passedThisSession || !canPassUpdate) && (
          <div className="fixed inset-0 z-[10000] flex flex-col items-center justify-center p-4 sm:p-6 select-none overflow-y-auto">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => {
                if (canPassUpdate && !downloadState.isDownloading) {
                  triggerHaptic("light");
                  passUpdateThisTime();
                }
              }}
              className="fixed inset-0 bg-slate-950/85 dark:bg-[#06080f]/92 backdrop-blur-xl pointer-events-auto"
            />

            {/* Center Update Card */}
            <motion.div
              initial={{ scale: 0.94, opacity: 0, y: 16 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.94, opacity: 0, y: 12 }}
              transition={{ type: "spring", stiffness: 380, damping: 28, mass: 0.75 }}
              className="relative z-10 w-full max-w-sm my-auto bg-white dark:bg-[#131722] border border-slate-200/90 dark:border-white/[0.09] rounded-[2rem] p-6 shadow-2xl text-center"
            >
              <div className="w-16 h-16 mx-auto mb-4 rounded-2xl bg-indigo-500/12 dark:bg-indigo-500/20 border border-indigo-500/25 flex items-center justify-center text-indigo-600 dark:text-indigo-400 shadow-inner">
                <Download
                  size={30}
                  strokeWidth={2.25}
                  className={downloadState.isDownloading ? "animate-bounce" : ""}
                />
              </div>

              <span
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-[10px] font-extrabold uppercase tracking-widest mb-2.5 ${
                  canPassUpdate
                    ? "bg-indigo-500/12 text-indigo-600 dark:text-indigo-400 border-indigo-500/25"
                    : "bg-rose-500/12 text-rose-600 dark:text-rose-400 border-rose-500/25"
                }`}
              >
                {canPassUpdate ? "Update Available" : "Mandatory Update"}
              </span>

              <h2 className="text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white mb-2">
                {canPassUpdate ? "New Update Available" : "Update Required"}
              </h2>

              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed mb-5">
                {canPassUpdate
                  ? `A newer version of Buzz POS (v${latestRelease.version}) is available with improvements and fixes.`
                  : `Please download and install v${latestRelease.version} to continue using Buzz POS.`}
              </p>

              {/* Version Comparison Box */}
              <div className="rounded-2xl bg-slate-50 dark:bg-[#0c0f17] border border-slate-200/80 dark:border-white/[0.07] p-3.5 mb-5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex-1 text-left">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                      Installed
                    </div>
                    <div className="font-mono text-sm font-bold text-rose-600 dark:text-rose-400 mt-0.5">
                      v{appVersion}
                    </div>
                  </div>

                  <div className="w-8 h-8 rounded-xl bg-slate-200/70 dark:bg-slate-800/80 flex items-center justify-center text-slate-500 dark:text-slate-400 shrink-0">
                    <ArrowRight size={15} />
                  </div>

                  <div className="flex-1 text-right">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                      Latest Release
                    </div>
                    <div className="font-mono text-sm font-extrabold text-emerald-600 dark:text-emerald-400 mt-0.5">
                      v{latestRelease.version}
                    </div>
                  </div>
                </div>

                {latestRelease.notes && (() => {
                  const parsedNotes = parseReleaseNotes(latestRelease.notes);
                  if (parsedNotes.length === 0) return null;
                  return (
                    <div className="mt-3 pt-2.5 border-t border-slate-200/70 dark:border-white/[0.06] text-left">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500 mb-2">
                        What's New
                      </div>
                      <div className="max-h-44 sm:max-h-52 overflow-y-auto overscroll-contain pr-1.5 space-y-2 custom-scrollbar select-text">
                        {parsedNotes.map((item, idx) => {
                          if (item.type === "heading") {
                            return (
                              <div
                                key={idx}
                                className="text-[11px] font-extrabold uppercase tracking-wider text-indigo-600 dark:text-indigo-400 pt-1 first:pt-0"
                              >
                                {renderInlineTokens(item.text)}
                              </div>
                            );
                          }
                          if (item.type === "bullet") {
                            return (
                              <div
                                key={idx}
                                className="flex items-start gap-2 text-xs text-slate-600 dark:text-slate-300 leading-relaxed"
                              >
                                <span className="mt-1.5 w-1.5 h-1.5 rounded-full bg-indigo-500 dark:bg-indigo-400 shrink-0" />
                                <div className="flex-1 min-w-0">
                                  {renderInlineTokens(item.text)}
                                </div>
                              </div>
                            );
                          }
                          return (
                            <p
                              key={idx}
                              className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed"
                            >
                              {renderInlineTokens(item.text)}
                            </p>
                          );
                        })}
                      </div>
                    </div>
                  );
                })()}
              </div>

              {/* In-App Download Progress Bar */}
              {(downloadState.isDownloading ||
                downloadState.status === "installing" ||
                downloadState.status === "completed" ||
                downloadState.status === "error") && (
                <div
                  className={`rounded-2xl p-3.5 mb-4 text-left border transition-colors ${
                    downloadState.status === "error"
                      ? "bg-rose-500/8 dark:bg-rose-500/12 border-rose-500/25"
                      : downloadState.status === "completed"
                      ? "bg-emerald-500/8 dark:bg-emerald-500/12 border-emerald-500/25"
                      : "bg-indigo-500/8 dark:bg-indigo-500/12 border-indigo-500/20"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <span className="text-xs font-bold text-slate-800 dark:text-slate-200 truncate">
                      {downloadState.status === "error"
                        ? downloadState.error || "Download failed — tap below to retry"
                        : downloadState.status === "installing"
                        ? "Launching package installer..."
                        : downloadState.status === "completed"
                        ? "APK downloaded & verified — ready to install"
                        : downloadState.status === "connecting"
                        ? "Connecting to update server..."
                        : `Downloading Buzz v${latestRelease.version}...`}
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span
                        className={`font-mono text-xs font-extrabold ${
                          downloadState.status === "error"
                            ? "text-rose-600 dark:text-rose-400"
                            : downloadState.status === "completed"
                            ? "text-emerald-600 dark:text-emerald-400"
                            : "text-indigo-600 dark:text-indigo-400"
                        }`}
                      >
                        {downloadState.progress}%
                      </span>
                      {downloadState.isDownloading && (
                        <button
                          type="button"
                          onClick={() => {
                            triggerHaptic("light");
                            cancelApkDownload();
                          }}
                          title="Cancel download"
                          className="p-0.5 rounded-full text-slate-400 hover:text-rose-500 hover:bg-rose-500/10 transition-colors cursor-pointer"
                        >
                          <X size={13} strokeWidth={2.5} />
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="w-full h-2.5 rounded-full bg-slate-200/80 dark:bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-150 ${
                        downloadState.status === "error"
                          ? "bg-rose-500"
                          : downloadState.progress >= 100
                          ? "bg-emerald-500"
                          : "bg-indigo-600 dark:bg-indigo-500"
                      }`}
                      style={{ width: `${Math.max(4, Math.min(100, downloadState.progress))}%` }}
                    />
                  </div>
                  {downloadState.totalBytes > 0 && (
                    <div className="flex items-center justify-between text-[10px] font-medium text-slate-500 dark:text-slate-400 mt-1.5">
                      <span className="font-mono tabular-nums">
                        {(downloadState.downloadedBytes / (1024 * 1024)).toFixed(1)} MB /{" "}
                        {(downloadState.totalBytes / (1024 * 1024)).toFixed(1)} MB
                      </span>
                      <span>Auto-deletes APK after install</span>
                    </div>
                  )}
                </div>
              )}

              <div className="space-y-2.5">
                <button
                  type="button"
                  disabled={downloadState.isDownloading}
                  onClick={() => {
                    triggerHaptic("heavy");
                    triggerInstantApkDownload(
                      latestRelease.downloadUrl,
                      latestRelease.version,
                      latestRelease.sizeBytes
                    );
                  }}
                  className={`w-full py-3.5 px-4 disabled:opacity-75 active:scale-[0.98] text-white font-extrabold rounded-2xl text-sm shadow-lg transition-all flex items-center justify-center gap-2 cursor-pointer ${
                    downloadState.status === "completed"
                      ? "bg-emerald-600 hover:bg-emerald-500 shadow-emerald-600/30"
                      : "bg-indigo-600 hover:bg-indigo-500 shadow-indigo-600/30"
                  }`}
                >
                  {downloadState.status === "completed" ? (
                    <CheckCircle2 size={17} strokeWidth={2.5} />
                  ) : (
                    <Download
                      size={17}
                      strokeWidth={2.5}
                      className={downloadState.isDownloading ? "animate-bounce" : ""}
                    />
                  )}
                  <span>
                    {downloadState.status === "connecting"
                      ? "Connecting to server..."
                      : downloadState.isDownloading
                      ? `Downloading in App... ${downloadState.progress}%`
                      : downloadState.status === "installing"
                      ? "Installing Update..."
                      : downloadState.status === "completed"
                      ? "Install Downloaded Update"
                      : downloadState.status === "error"
                      ? "Retry In-App Download"
                      : "Update Now (In-App Download)"}
                  </span>
                </button>

                {canPassUpdate ? (
                  <button
                    type="button"
                    disabled={downloadState.isDownloading}
                    onClick={() => {
                      triggerHaptic("light");
                      passUpdateThisTime();
                    }}
                    className="w-full py-3 px-4 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800/90 dark:hover:bg-slate-800 disabled:opacity-50 active:scale-[0.98] text-slate-700 dark:text-slate-200 font-bold rounded-2xl text-xs border border-slate-200/80 dark:border-white/[0.07] transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <span>Pass This Time</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={checkingVersion || downloadState.isDownloading}
                    onClick={() => {
                      triggerHaptic("light");
                      refreshVersionCheck();
                    }}
                    className="w-full py-2.5 px-4 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800/80 dark:hover:bg-slate-800 active:scale-[0.98] text-slate-600 dark:text-slate-300 font-bold rounded-xl text-xs border border-slate-200/80 dark:border-white/[0.06] transition-all flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw size={13} className={checkingVersion ? "animate-spin" : ""} />
                    <span>{checkingVersion ? "Checking version..." : "Already updated? Check again"}</span>
                  </button>
                )}
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Double back button exit toast for Android wrapper */}
      <AnimatePresence>
        {showExitToast && (
          <div className="fixed bottom-28 left-1/2 -translate-x-1/2 z-[9999] pointer-events-none">
            <motion.div
              initial={{ opacity: 0, y: 15, scale: 0.95 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 10, scale: 0.95 }}
              transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
              className="bg-slate-950/90 dark:bg-slate-900/95 text-white dark:text-slate-100 font-extrabold text-[11px] uppercase tracking-wider py-3 px-6 rounded-2xl shadow-2xl border border-slate-800/80 dark:border-slate-800 backdrop-blur-md flex items-center gap-2 whitespace-nowrap"
            >
              <span>Press back again to exit</span>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </MotionConfig>
  );
}

import { ErrorBoundary } from "./components/ErrorBoundary";

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <ProductsProvider>
          <BillsProvider>
            <CartProvider>
              <BrowserRouter>
                <div
                  className="h-[100dvh] w-full overflow-hidden text-slate-800 dark:text-slate-100 bg-slate-50 dark:bg-[#0b0e17] selection:bg-indigo-500/30 selection:text-indigo-900 font-sans relative transition-colors duration-300 flex flex-col"
                >
                  <div className="absolute inset-0 overflow-hidden -z-10 pointer-events-none bg-slate-50 dark:bg-[#0b0e17]" />

                  <AppContent />
                </div>
              </BrowserRouter>
            </CartProvider>
          </BillsProvider>
        </ProductsProvider>
      </AuthProvider>
    </ErrorBoundary>
  );
}
