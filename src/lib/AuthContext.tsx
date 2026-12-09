import {
  createContext,
  useContext,
  ReactNode,
  useState,
  useEffect,
  useRef,
} from "react";
import {
  onAuthStateChanged,
  signOut as firebaseSignOut,
  signInWithPopup,
  signInWithCredential,
  GoogleAuthProvider,
  updateProfile,
  User,
} from "firebase/auth";
import { auth, db, USE_PRODUCTION_DB_IN_DEV } from "./firebase";
import {
  doc,
  onSnapshot,
  setDoc,
  getDoc,
  getDocFromServer,
  deleteDoc,
  collection,
  query,
  where,
  orderBy,
  getDocs,
  getDocsFromServer,
  writeBatch,
} from "firebase/firestore";
import { Capacitor } from "@capacitor/core";
import { FirebaseAuthentication } from "@capacitor-firebase/authentication";
import {
  showLocalNotification,
  getDeviceId,
  markLocalSecurityAlertTriggered,
  isPerformanceModeEnabled,
  applyPerformanceMode,
} from "./utils";
import { logActivity } from "./firestoreHooks";
import {
  publishCloudflareEvent,
  fetchEdgeProfilePhoto,
  pushEdgeProfilePhoto,
} from "./cloudflareEvents";

import { updateStatusBarTheme } from "./capacitor";
import { shouldEnforceForcedLogout } from "./adminAccountUtils";

const BLOCKED_LOGIN_MESSAGE =
  "Your account has been blocked by the administrator. You cannot log in to this app.";

export const getSystemDefaultTheme = (): "dark" | "light" => {
  if (typeof window !== "undefined" && window.matchMedia) {
    return window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  }
  return "light";
};

export const applyAppTheme = (theme: "dark" | "light", uid?: string) => {
  const isDark = theme === "dark";
  if (isDark) {
    document.documentElement.classList.add("dark");
  } else {
    document.documentElement.classList.remove("dark");
  }
  localStorage.setItem("theme", theme);
  if (uid) {
    localStorage.setItem(`theme_${uid}`, theme);
  }
  updateStatusBarTheme(isDark);
  window.dispatchEvent(new CustomEvent("themeChanged", { detail: { theme } }));
};

interface AuthContextType {
  user: User | null;
  loading: boolean;
  isAdmin: boolean;
  isRealAdmin: boolean;
  signOut: () => Promise<void>;
  signInWithGoogle: () => Promise<void>;
  failedAttempts: number;
  lockedByAdmin: boolean;
  incrementFailedAttempts: () => Promise<void>;
  resetFailedAttempts: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  loading: true,
  isAdmin: false,
  isRealAdmin: false,
  signOut: async () => {},
  signInWithGoogle: async () => {},
  failedAttempts: 0,
  lockedByAdmin: false,
  incrementFailedAttempts: async () => {},
  resetFailedAttempts: async () => {},
});

const fetchFreshDoc = async (ref: ReturnType<typeof doc>) => {
  const isOnline = typeof navigator === "undefined" || navigator.onLine !== false;
  if (isOnline) {
    const delays = [0, 350, 800];
    for (let i = 0; i < delays.length; i++) {
      if (delays[i] > 0) {
        await new Promise((resolve) => setTimeout(resolve, delays[i]));
      }
      try {
        return await getDocFromServer(ref);
      } catch {}
    }
  }
  return await getDoc(ref).catch(() => null);
};

const wipeLocalAccountCache = (uid: string, email?: string) => {
  localStorage.removeItem(`is_admin_cached_${uid}`);
  localStorage.removeItem(`is_real_admin_cached_${uid}`);
  localStorage.removeItem(`custom_user_photo_${uid}`);
  localStorage.removeItem(`custom_user_photo_ts_${uid}`);
  localStorage.removeItem(`custom_user_photo_dirty_${uid}`);
  localStorage.removeItem(`custom_user_photo_verified_${uid}`);
  localStorage.removeItem(`custom_user_name_${uid}`);
  localStorage.removeItem(`is_blocked_cached_${uid}`);
  localStorage.removeItem(`theme_${uid}`);
  localStorage.removeItem(`hapticsEnabled_${uid}`);
  localStorage.removeItem(`notifications_${uid}`);
  localStorage.removeItem(`keepScreenOn_${uid}`);
  localStorage.removeItem(`performanceMode_${uid}`);
  localStorage.removeItem(`tempAdminAuth_${uid}`);
  try {
    sessionStorage.removeItem(`profile_photo_synced_${uid}`);
  } catch {}
  const normEmail = String(email || "").trim().toLowerCase();
  if (normEmail) {
    localStorage.removeItem(`custom_user_photo_email_${normEmail}`);
    localStorage.removeItem(`custom_user_photo_email_ts_${normEmail}`);
    localStorage.removeItem(`custom_user_name_email_${normEmail}`);
  }
};

export const preloadProfileImage = (src?: string | null): Promise<void> => {
  const clean = String(src || "").trim();
  if (!clean || typeof window === "undefined" || typeof Image === "undefined") {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const img = new Image();
    const timer = setTimeout(() => resolve(), 450);
    img.onload = () => {
      clearTimeout(timer);
      if (typeof img.decode === "function") {
        img
          .decode()
          .catch(() => {})
          .finally(() => resolve());
      } else {
        resolve();
      }
    };
    img.onerror = () => {
      clearTimeout(timer);
      resolve();
    };
    img.src = clean;
  });
};

export const saveResolvedProfilePhotoToCache = (
  uid: string,
  email: string | undefined | null,
  photoUrl: string,
  timestampMs: number,
  options?: { isPendingLocalUpload?: boolean }
) => {
  const cleanPhoto = String(photoUrl || "").trim();
  const cleanEmail = String(email || "").trim().toLowerCase();
  const ts = timestampMs > 0 ? timestampMs : 0;
  try {
    if (cleanPhoto && (ts > 0 || cleanPhoto.startsWith("data:image/"))) {
      localStorage.setItem(`custom_user_photo_${uid}`, cleanPhoto);
      if (ts > 0) {
        localStorage.setItem(`custom_user_photo_ts_${uid}`, String(ts));
      }
      if (options?.isPendingLocalUpload) {
        localStorage.setItem(`custom_user_photo_dirty_${uid}`, "true");
      } else {
        localStorage.removeItem(`custom_user_photo_dirty_${uid}`);
      }
      if (cleanEmail) {
        localStorage.setItem(`custom_user_photo_email_${cleanEmail}`, cleanPhoto);
        if (ts > 0) {
          localStorage.setItem(`custom_user_photo_email_ts_${cleanEmail}`, String(ts));
        }
      }
    } else if (!cleanPhoto && ts > 0) {
      localStorage.removeItem(`custom_user_photo_${uid}`);
      localStorage.setItem(`custom_user_photo_ts_${uid}`, String(ts));
      if (options?.isPendingLocalUpload) {
        localStorage.setItem(`custom_user_photo_dirty_${uid}`, "true");
      } else {
        localStorage.removeItem(`custom_user_photo_dirty_${uid}`);
      }
      if (cleanEmail) {
        localStorage.removeItem(`custom_user_photo_email_${cleanEmail}`);
        localStorage.setItem(`custom_user_photo_email_ts_${cleanEmail}`, String(ts));
      }
    } else {
      // Fallback Google OAuth photo with ts === 0: do NOT store as a custom_user_photo_* entry
      // so it can never be mistaken for a user-uploaded custom photo on subsequent logins.
      localStorage.removeItem(`custom_user_photo_dirty_${uid}`);
    }
    localStorage.setItem(`custom_user_photo_verified_${uid}`, "true");
    sessionStorage.setItem(`profile_photo_synced_${uid}`, "true");
  } catch {}
};

export const getResolvedUserPhoto = (
  baseUser?: User | null,
  fallbackOverride?: string
): string => {
  if (!baseUser?.uid) return "";
  const uid = baseUser.uid;
  const providerInfo = baseUser.providerData || [];
  const rawEmailDesc = Object.getOwnPropertyDescriptor(baseUser, "email");
  const rawEmail =
    (rawEmailDesc && "value" in rawEmailDesc ? rawEmailDesc.value : "") ||
    providerInfo.find((p) => p.email)?.email ||
    "";
  const normEmail = String(rawEmail || "").trim().toLowerCase();

  try {
    const localUidPhoto = localStorage.getItem(`custom_user_photo_${uid}`) || "";
    const localUidTs = Number(localStorage.getItem(`custom_user_photo_ts_${uid}`) || 0);
    const localEmailPhoto = normEmail
      ? localStorage.getItem(`custom_user_photo_email_${normEmail}`) || ""
      : "";
    const localEmailTs = normEmail
      ? Number(localStorage.getItem(`custom_user_photo_email_ts_${normEmail}`) || 0)
      : 0;

    if (localUidPhoto && localEmailPhoto) {
      if (localEmailTs > localUidTs) return localEmailPhoto;
      if (localUidTs > localEmailTs) return localUidPhoto;
      if (
        localEmailPhoto.startsWith("data:image/") &&
        !localUidPhoto.startsWith("data:image/")
      ) {
        return localEmailPhoto;
      }
      return localUidPhoto;
    }
    if (localUidPhoto) return localUidPhoto;
    if (localEmailPhoto) return localEmailPhoto;

    const cachedAccountsRaw = localStorage.getItem("admin_cached_accounts");
    if (cachedAccountsRaw) {
      const parsed = JSON.parse(cachedAccountsRaw);
      if (Array.isArray(parsed)) {
        const match = parsed.find(
          (acc: any) =>
            acc?.uid === uid ||
            (Array.isArray(acc?.allUids) && acc.allUids.includes(uid)) ||
            (normEmail && String(acc?.email || "").trim().toLowerCase() === normEmail)
        );
        if (match?.customPhotoURL) {
          return String(match.customPhotoURL).trim();
        }
      }
    }

    // Never fall back to the stale Firebase Auth Google OAuth photo until Firestore profile sync has verified
    // that no custom photo exists in settings/profile_*
    const isVerified =
      sessionStorage.getItem(`profile_photo_synced_${uid}`) === "true" ||
      localStorage.getItem(`custom_user_photo_verified_${uid}`) === "true";
    if (!isVerified) {
      return "";
    }
  } catch {}

  const googlePhoto = providerInfo.find((p) => p.providerId === "google.com")?.photoURL;
  if (googlePhoto) return googlePhoto;
  return fallbackOverride || "";
};

export const getResolvedUserName = (
  baseUser?: User | null,
  fallbackOverride?: string
): string => {
  if (!baseUser?.uid) return "";
  const uid = baseUser.uid;
  const providerInfo = baseUser.providerData || [];
  const rawEmailDesc = Object.getOwnPropertyDescriptor(baseUser, "email");
  const rawEmail =
    (rawEmailDesc && "value" in rawEmailDesc ? rawEmailDesc.value : "") ||
    providerInfo.find((p) => p.email)?.email ||
    "";
  const normEmail = String(rawEmail || "").trim().toLowerCase();

  try {
    const localName = localStorage.getItem(`custom_user_name_${uid}`);
    if (localName !== null && localName !== "") return localName;
    if (normEmail) {
      const emailName = localStorage.getItem(`custom_user_name_email_${normEmail}`);
      if (emailName !== null && emailName !== "") return emailName;
    }
  } catch {}

  const rawNameDesc = Object.getOwnPropertyDescriptor(baseUser, "displayName");
  const baseName =
    rawNameDesc && "value" in rawNameDesc ? rawNameDesc.value : "";
  return (
    fallbackOverride ||
    baseName ||
    providerInfo.find((p) => p.displayName)?.displayName ||
    ""
  );
};

const cloneUserWithLiveGetters = (
  baseUser: User,
  overrides?: {
    photoURL?: string;
    displayName?: string;
    email?: string;
  }
): User => {
  const uid = baseUser.uid;
  const providerInfo = baseUser.providerData || [];
  const rawPhotoDesc = Object.getOwnPropertyDescriptor(baseUser, "photoURL");
  const rawNameDesc = Object.getOwnPropertyDescriptor(baseUser, "displayName");
  const rawEmailDesc = Object.getOwnPropertyDescriptor(baseUser, "email");

  let fallbackPhoto =
    overrides?.photoURL !== undefined
      ? overrides.photoURL
      : (rawPhotoDesc && "value" in rawPhotoDesc
          ? rawPhotoDesc.value
          : baseUser.photoURL) ||
        providerInfo.find((p) => p.providerId === "google.com")?.photoURL ||
        "";
  let fallbackName =
    overrides?.displayName !== undefined
      ? overrides.displayName
      : (rawNameDesc && "value" in rawNameDesc
          ? rawNameDesc.value
          : baseUser.displayName) ||
        providerInfo.find((p) => p.displayName)?.displayName ||
        "";
  let fallbackEmail =
    overrides?.email !== undefined
      ? overrides.email
      : (rawEmailDesc && "value" in rawEmailDesc
          ? rawEmailDesc.value
          : baseUser.email) ||
        providerInfo.find((p) => p.email)?.email ||
        "";

  const updated = Object.assign(
    Object.create(Object.getPrototypeOf(baseUser)),
    baseUser
  );

  Object.defineProperty(updated, "photoURL", {
    get() {
      return getResolvedUserPhoto(baseUser, fallbackPhoto);
    },
    set(val) {
      fallbackPhoto = val || "";
      if (val) {
        const normEmail = String(fallbackEmail || "").trim().toLowerCase();
        try {
          const existingTs = Number(localStorage.getItem(`custom_user_photo_ts_${uid}`) || 0);
          saveResolvedProfilePhotoToCache(uid, normEmail, val, existingTs);
        } catch {}
      }
    },
    enumerable: true,
    configurable: true,
  });

  Object.defineProperty(updated, "displayName", {
    get() {
      return getResolvedUserName(baseUser, fallbackName);
    },
    set(val) {
      fallbackName = val || "";
      if (val) {
        try {
          localStorage.setItem(`custom_user_name_${uid}`, val);
          const normEmail = String(fallbackEmail || "").trim().toLowerCase();
          if (normEmail) {
            localStorage.setItem(`custom_user_name_email_${normEmail}`, val);
          }
        } catch {}
      }
    },
    enumerable: true,
    configurable: true,
  });

  Object.defineProperty(updated, "email", {
    get() {
      return (
        fallbackEmail ||
        providerInfo.find((p) => p.email)?.email ||
        ""
      );
    },
    set(val) {
      fallbackEmail = val || "";
    },
    enumerable: true,
    configurable: true,
  });

  return updated as User;
};

export const AuthProvider = ({ children }: { children: ReactNode }) => {
  // Only initialize user synchronously on frame 0 if their custom photo was already synced in this session or offline;
  // otherwise wait the ~200-400ms for Firestore profile resolution so the old Google photo never flashes for 3 seconds on login.
  const [user, setUser] = useState<User | null>(() => {
    if (!auth.currentUser) return null;
    const u = auth.currentUser;
    const alreadySyncedThisSession =
      typeof sessionStorage !== "undefined" &&
      sessionStorage.getItem(`profile_photo_synced_${u.uid}`) === "true";
    const isOffline =
      typeof navigator !== "undefined" && navigator.onLine === false;
    return alreadySyncedThisSession || isOffline
      ? cloneUserWithLiveGetters(u)
      : null;
  });
  const [loading, setLoading] = useState(true);
  const [isAdmin, setIsAdmin] = useState<boolean>(() => {
    const u = auth.currentUser;
    if (!u) return false;
    const email = (u.email || u.providerData?.find((p) => p.email)?.email || "")
      .trim()
      .toLowerCase();
    return (
      email === "suman.das.199972@gmail.com" ||
      localStorage.getItem(`is_admin_cached_${u.uid}`) === "true" ||
      localStorage.getItem(`is_real_admin_cached_${u.uid}`) === "true" ||
      Boolean(email && localStorage.getItem(`is_admin_email_${email}`) === "true")
    );
  });
  const [isRealAdmin, setIsRealAdmin] = useState<boolean>(() => {
    const u = auth.currentUser;
    if (!u) return false;
    const email = (u.email || u.providerData?.find((p) => p.email)?.email || "")
      .trim()
      .toLowerCase();
    return (
      email === "suman.das.199972@gmail.com" ||
      localStorage.getItem(`is_real_admin_cached_${u.uid}`) === "true" ||
      localStorage.getItem(`is_admin_cached_${u.uid}`) === "true" ||
      Boolean(email && localStorage.getItem(`is_admin_email_${email}`) === "true")
    );
  });
  const [failedAttempts, setFailedAttempts] = useState(0);
  const [lockedByAdmin, setLockedByAdmin] = useState(false);
  const skipProfileWriteRef = useRef(false);
  const profileConfirmedInDbRef = useRef(false);
  const isExplicitGoogleSignInRef = useRef(false);
  const recreatedAtRef = useRef(0);

  const notifyAndEnforceBlockedLogout = async (message: string) => {
    skipProfileWriteRef.current = true;
    localStorage.setItem("adminLogoutMessage", message);
    window.dispatchEvent(
      new CustomEvent("adminLogoutMessage", { detail: message })
    );
    await signOut();
  };

  // Listen to device OS theme changes while user is not signed in
  useEffect(() => {
    if (user) return;
    if (typeof window === "undefined" || !window.matchMedia) return;

    const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    const syncUnauthenticatedTheme = () => {
      const savedGlobal = localStorage.getItem("theme");
      if (savedGlobal === "dark" || savedGlobal === "light") {
        const isDark = savedGlobal === "dark";
        document.documentElement.classList.toggle("dark", isDark);
        updateStatusBarTheme(isDark);
      } else {
        const isDark = mediaQuery.matches;
        document.documentElement.classList.toggle("dark", isDark);
        updateStatusBarTheme(isDark);
        window.dispatchEvent(
          new CustomEvent("themeChanged", {
            detail: { theme: isDark ? "dark" : "light" },
          })
        );
      }
    };

    syncUnauthenticatedTheme();

    const handleChange = () => syncUnauthenticatedTheme();
    if (typeof mediaQuery.addEventListener === "function") {
      mediaQuery.addEventListener("change", handleChange);
      return () => mediaQuery.removeEventListener("change", handleChange);
    }
  }, [user]);

  useEffect(() => {
    const unsubscribeAuth = onAuthStateChanged(auth, (currentUser) => {
      localStorage.removeItem("local_dev_bypass_user");

      if (currentUser) {
        if (currentUser.isAnonymous) {
          firebaseSignOut(auth).catch(() => {});
          setUser(null);
          setIsAdmin(false);
          setIsRealAdmin(false);
          setLoading(false);
          return;
        }
        skipProfileWriteRef.current = false;
        profileConfirmedInDbRef.current = false;
        // Clear any dev bypass if a real user logged in
        localStorage.removeItem("local_dev_bypass_user");
        // Resolve email, name, and photo from both top-level and providers list (very common on mobile/Capacitor)
        const providerInfo = currentUser.providerData || [];
        const googleProvider =
          providerInfo.find((p) => p.providerId === "google.com") ||
          providerInfo[0];
        let resolvedEmail =
          currentUser.email || providerInfo.find((p) => p.email)?.email || "";
        let resolvedName =
          currentUser.displayName ||
          providerInfo.find((p) => p.displayName)?.displayName ||
          "";
        let originalPhotoURL = currentUser.photoURL;
        const patchedCurrentUser = cloneUserWithLiveGetters(currentUser, {
          photoURL: originalPhotoURL || "",
          displayName: resolvedName,
          email: resolvedEmail,
        });

        const isOwner =
          resolvedEmail.trim().toLowerCase() === "suman.das.199972@gmail.com";
        const profileDoc = doc(db, "settings", `profile_${currentUser.uid}`);
        const blockedListDoc = doc(db, "settings", "blocked_accounts");
        const deletedListDoc = doc(db, "settings", "deleted_accounts");

        const explicitSignInTs = Number(
          sessionStorage.getItem("explicit_google_signin_ts") || "0"
        );
        const isFreshExplicitSignIn =
          isExplicitGoogleSignInRef.current ||
          (explicitSignInTs > 0 && Date.now() - explicitSignInTs < 30000);

        // Only reject from local cache during passive background startup (never during explicit Google sign-in,
        // because an Admin may have deleted/unblocked the account since it was banned).
        if (
          !isOwner &&
          !isFreshExplicitSignIn &&
          localStorage.getItem(`is_blocked_cached_${currentUser.uid}`) === "true"
        ) {
          // Still verify with Firestore below before locking out if online, or reject immediately if offline
          if (typeof navigator !== "undefined" && !navigator.onLine) {
            setLoading(false);
            notifyAndEnforceBlockedLogout(BLOCKED_LOGIN_MESSAGE);
            return;
          }
        }

        // Load instantly from cache
        const normInitialEmail = resolvedEmail.trim().toLowerCase();
        const cachedAdminRaw = localStorage.getItem(`is_admin_cached_${currentUser.uid}`);
        const cachedRealAdminRaw = localStorage.getItem(`is_real_admin_cached_${currentUser.uid}`);
        const cachedEmailAdminRaw = normInitialEmail
          ? localStorage.getItem(`is_admin_email_${normInitialEmail}`)
          : null;
        const cachedAdmin =
          cachedAdminRaw === "true" ||
          cachedRealAdminRaw === "true" ||
          cachedEmailAdminRaw === "true" ||
          (cachedAdminRaw === null && isOwner);
        const cachedRealAdmin =
          cachedRealAdminRaw === "true" ||
          cachedAdminRaw === "true" ||
          cachedEmailAdminRaw === "true" ||
          (cachedRealAdminRaw === null && isOwner);
        if (cachedRealAdmin) {
          sessionStorage.setItem("adminAuth", "true");
        } else {
          sessionStorage.removeItem("adminAuth");
        }
        setIsAdmin(cachedAdmin);
        setIsRealAdmin(cachedRealAdmin);

        const isOfflineNow =
          typeof navigator !== "undefined" && navigator.onLine === false;
        const alreadySyncedPhotoThisSession =
          typeof sessionStorage !== "undefined" &&
          sessionStorage.getItem(`profile_photo_synced_${currentUser.uid}`) === "true";

        let hasRevealedSession = false;
        const revealAuthenticatedUser = (
          overridePhoto?: string,
          overrideName?: string,
          overrideEmail?: string
        ) => {
          if (hasRevealedSession) return;
          hasRevealedSession = true;
          setUser(
            cloneUserWithLiveGetters(currentUser, {
              photoURL:
                overridePhoto !== undefined
                  ? overridePhoto
                  : originalPhotoURL || "",
              displayName:
                overrideName !== undefined ? overrideName : resolvedName,
              email:
                overrideEmail !== undefined ? overrideEmail : resolvedEmail,
            })
          );
          setLoading(false);
          window.dispatchEvent(new Event("profilePhotoUpdated"));
        };

        const hasCachedLocalPhoto = Boolean(
          localStorage.getItem(`custom_user_photo_${currentUser.uid}`) ||
            (normInitialEmail &&
              localStorage.getItem(`custom_user_photo_email_${normInitialEmail}`)) ||
            localStorage.getItem(`custom_user_photo_verified_${currentUser.uid}`) === "true"
        );

        if (isOfflineNow || alreadySyncedPhotoThisSession || hasCachedLocalPhoto) {
          revealAuthenticatedUser();
        }

        // Safety fallback so a slow network on a brand-new device never blocks login longer than 900ms
        const revealSafetyTimer = setTimeout(() => {
          revealAuthenticatedUser();
        }, 900);

        const fetchBestSiblingPhoto = async (rawEmailVal: string, emailToMatch: string) => {
          if (!emailToMatch || isOfflineNow) return null;
          try {
            const [edgePhoto, targetedSnap] = await Promise.all([
              fetchEdgeProfilePhoto(emailToMatch).catch(() => null),
              (async () => {
                const emailCandidates = Array.from(
                  new Set([rawEmailVal.trim(), emailToMatch].filter(Boolean))
                );
                for (const candidate of emailCandidates) {
                  try {
                    const q = query(
                      collection(db, "settings"),
                      where("email", "==", candidate)
                    );
                    const snap = await Promise.race([
                      getDocsFromServer(q).catch(() => getDocs(q)),
                      new Promise<null>((resolve) => setTimeout(() => resolve(null), 4500)),
                    ]);
                    if (snap && snap.docs.length > 0) return snap;
                  } catch {}
                }
                return null;
              })(),
            ]);

            let bestPhoto = edgePhoto?.photoUrl || "";
            let bestPhotoTs = Number(edgePhoto?.photoUpdatedAt || 0);
            let bestName = edgePhoto?.displayName || "";
            let siblingIsAdmin: boolean | undefined = undefined;
            let siblingTheme: "dark" | "light" | undefined = undefined;
            let siblingHaptics: boolean | undefined = undefined;
            let siblingNotifications: boolean | undefined = undefined;
            let siblingKeepScreenOn: boolean | undefined = undefined;
            let siblingPerformanceMode: boolean | undefined = undefined;
            let latestSiblingUpdatedAt = 0;

            if (targetedSnap) {
              targetedSnap.docs.forEach((d) => {
                if (!d.id.startsWith("profile_")) return;
                const dData = d.data();
                const dEmail = String(dData?.email || "").trim().toLowerCase();
                if (dEmail !== emailToMatch) return;
                const docUpd = Number(dData?.updatedAt || dData?.createdAt || 0);
                if (dData?.isAdmin === true || dData?.role === "admin") {
                  siblingIsAdmin = true;
                } else if (siblingIsAdmin === undefined && (dData?.isAdmin === false || dData?.role === "user")) {
                  siblingIsAdmin = false;
                }
                if (docUpd >= latestSiblingUpdatedAt) {
                  latestSiblingUpdatedAt = docUpd;
                  if (dData?.theme === "dark" || dData?.theme === "light") {
                    siblingTheme = dData.theme;
                  }
                  if (typeof dData?.hapticsEnabled === "boolean") {
                    siblingHaptics = dData.hapticsEnabled;
                  }
                  if (typeof dData?.notifications === "boolean") {
                    siblingNotifications = dData.notifications;
                  }
                  if (dData?.keepScreenOnResetV2 === true && typeof dData?.keepScreenOn === "boolean") {
                    siblingKeepScreenOn = dData.keepScreenOn;
                  }
                  if (dData?.performanceModeResetV2 === true && typeof dData?.performanceMode === "boolean") {
                    siblingPerformanceMode = dData.performanceMode;
                  }
                }
                const pUrl = String(dData?.customPhotoURL || "").trim();
                if (!pUrl) return;
                const rawPhotoTs = Number(dData?.photoUpdatedAt || 0);
                const fallbackDocTs = Number(dData?.updatedAt || dData?.createdAt || 0);
                const pTs = rawPhotoTs > 0 ? rawPhotoTs : fallbackDocTs;
                const isBetter =
                  !bestPhoto ||
                  (pTs > 0 && bestPhotoTs > 0
                    ? pTs > bestPhotoTs ||
                      (pTs === bestPhotoTs &&
                        pUrl.startsWith("data:image/") &&
                        !bestPhoto.startsWith("data:image/"))
                    : pTs > bestPhotoTs ||
                      (pUrl.startsWith("data:image/") &&
                        !bestPhoto.startsWith("data:image/")));
                if (isBetter) {
                  bestPhoto = pUrl;
                  bestPhotoTs = pTs;
                  if (dData?.displayName) {
                    bestName = String(dData.displayName).trim();
                  }
                }
              });
            }

            return bestPhoto || siblingIsAdmin !== undefined || siblingTheme !== undefined
              ? {
                  photoUrl: bestPhoto,
                  photoTs: bestPhotoTs,
                  displayName: bestName,
                  isAdmin: siblingIsAdmin,
                  theme: siblingTheme,
                  hapticsEnabled: siblingHaptics,
                  notifications: siblingNotifications,
                  keepScreenOn: siblingKeepScreenOn,
                  performanceMode: siblingPerformanceMode,
                }
              : null;
          } catch {
            return null;
          }
        };

        // Always query fresh server documents first when online so deleted/unblocked accounts and custom profile photos are resolved cleanly
        Promise.all([
          fetchFreshDoc(profileDoc),
          fetchFreshDoc(blockedListDoc),
          fetchFreshDoc(deletedListDoc),
          fetchBestSiblingPhoto(resolvedEmail, normInitialEmail),
        ])
          .then(async ([docSnap, blockedSnap, deletedSnap, siblingProfile]) => {
            clearTimeout(revealSafetyTimer);
            const normEmail = resolvedEmail.trim().toLowerCase();

            // 1. Check deleted_accounts registry first so we know if this account was deleted after any prior ban
            const deletedData = deletedSnap?.exists() ? deletedSnap.data() : null;
            const deletedUidsMap: Record<string, number> =
              deletedData?.deletedUids && typeof deletedData.deletedUids === "object"
                ? deletedData.deletedUids
                : {};
            const deletedEmailsMap: Record<string, number> =
              deletedData?.deletedEmails && typeof deletedData.deletedEmails === "object"
                ? deletedData.deletedEmails
                : {};
            const deletedAt = Math.max(
              Number(deletedUidsMap[currentUser.uid]) || 0,
              normEmail ? Number(deletedEmailsMap[normEmail]) || 0 : 0
            );
            const docRecreatedAt = docSnap?.exists()
              ? Number(docSnap.data()?.recreatedAt || 0)
              : 0;
            if (docRecreatedAt > recreatedAtRef.current) {
              recreatedAtRef.current = docRecreatedAt;
            }
            const wasDeleted =
              !isOwner && deletedAt > 0 && docRecreatedAt <= deletedAt;

            // 2. Check blocked_accounts registry & profile isBlocked flag
            // Note: If the account was deleted at or after the block registry update, deletion supersedes the old ban!
            const blockedData = blockedSnap?.exists() ? blockedSnap.data() : null;
            const blockedUpdatedAt = Number(blockedData?.updatedAt || 0);
            const blockedUids: string[] = Array.isArray(blockedData?.blockedUids)
              ? blockedData.blockedUids
              : [];
            const blockedEmails: string[] = Array.isArray(blockedData?.blockedEmails)
              ? blockedData.blockedEmails
              : [];
            const isBlockedInRegistry =
              !isOwner &&
              !(wasDeleted && deletedAt >= blockedUpdatedAt) &&
              (blockedUids.includes(currentUser.uid) ||
                (Boolean(normEmail) && blockedEmails.includes(normEmail)));
            const isBlockedInProfile =
              !isOwner &&
              !wasDeleted &&
              Boolean(docSnap?.exists()) &&
              docSnap!.data()?.isBlocked === true;

            if (isBlockedInRegistry || isBlockedInProfile) {
              localStorage.setItem(`is_blocked_cached_${currentUser.uid}`, "true");
              setLoading(false);
              notifyAndEnforceBlockedLogout(BLOCKED_LOGIN_MESSAGE);
              return;
            }
            localStorage.removeItem(`is_blocked_cached_${currentUser.uid}`);

            // 3. Handle account deletion enforcement vs. fresh account re-creation
            const currentExplicitTs = Number(
              sessionStorage.getItem("explicit_google_signin_ts") || "0"
            );
            const signedInExplicitlyNow =
              isExplicitGoogleSignInRef.current ||
              (currentExplicitTs > 0 && Date.now() - currentExplicitTs < 30000);

            if (wasDeleted && !signedInExplicitlyNow) {
              // Stale session on a device whose account was deleted by an Admin — force logout and delete any zombie doc
              skipProfileWriteRef.current = true;
              wipeLocalAccountCache(currentUser.uid, normEmail);
              deleteDoc(profileDoc).catch(() => {});
              setLoading(false);
              notifyAndEnforceBlockedLogout(
                "Your account was deleted by an administrator. You can sign in again to create a new account."
              );
              return;
            }

            const hasValidProfileDoc =
              Boolean(docSnap?.exists()) &&
              Boolean(docSnap?.data()?.uid || docSnap?.data()?.email || docSnap?.data()?.displayName);
            // If docSnap is a local cache miss (!docSnap.exists() with fromCache === true) while online,
            // never treat it as a brand-new account creation that overwrites the remote profile doc!
            const isUnverifiedCacheMiss =
              !hasValidProfileDoc &&
              !wasDeleted &&
              (!docSnap || Boolean(docSnap.metadata?.fromCache));
            const isCreatingFreshAccount = wasDeleted || (!hasValidProfileDoc && !isUnverifiedCacheMiss);
            const freshAccountTs = Math.max(Date.now(), deletedAt + 1000);

            let customPhotoURL = "";
            let shouldWritePhotoOnLogin = isCreatingFreshAccount;
            let photoTsToWrite = isCreatingFreshAccount ? freshAccountTs : 0;
            let savedName = resolvedName;
            let savedEmail = resolvedEmail;
            let makeAdmin = isOwner;

            const systemDefaultTheme = getSystemDefaultTheme();
            const currentCachedUserTheme = isCreatingFreshAccount
              ? null
              : localStorage.getItem(`theme_${currentUser.uid}`);
            const currentGlobalTheme = localStorage.getItem("theme");
            const fallbackTheme: "dark" | "light" =
              currentCachedUserTheme === "dark" || currentCachedUserTheme === "light"
                ? currentCachedUserTheme
                : currentGlobalTheme === "dark" || currentGlobalTheme === "light"
                ? currentGlobalTheme
                : document.documentElement.classList.contains("dark")
                ? "dark"
                : systemDefaultTheme;

            let theme: "dark" | "light" = fallbackTheme;
            let hapticsEnabled = true;
            let notifications = true;
            let keepScreenOn = false;
            let performanceMode = false;
            let isPrinterConnected = false;

            if (!isCreatingFreshAccount && (docSnap?.exists() || isUnverifiedCacheMiss)) {
              const data = docSnap?.exists() ? docSnap.data() : {};
              customPhotoURL = String(data.customPhotoURL || "").trim();
              savedName = data.displayName || siblingProfile?.displayName || resolvedName || "";
              savedEmail = data.email || resolvedEmail || "";

              // Never allow temporary PIN unlock (tempAdminAuth) to turn a user into an Admin
              if (data.tempAdminAuth === true && !isOwner) {
                makeAdmin = false;
              } else if (data.isAdmin !== undefined) {
                makeAdmin = data.isAdmin === true || siblingProfile?.isAdmin === true;
              } else if (data.role !== undefined) {
                makeAdmin = data.role === "admin" || siblingProfile?.isAdmin === true;
              } else {
                makeAdmin = isOwner || siblingProfile?.isAdmin === true;
              }

              // Clear any legacy tempAdminAuth flags from localStorage
              localStorage.removeItem("tempAdminAuth");
              localStorage.removeItem(`tempAdminAuth_${currentUser.uid}`);

              // Update admin state and cache immediately
              if (makeAdmin) {
                sessionStorage.setItem("adminAuth", "true");
              } else {
                sessionStorage.removeItem("adminAuth");
                window.dispatchEvent(new Event("adminAuthChanged"));
              }
              setIsAdmin(makeAdmin);
              setIsRealAdmin(makeAdmin);
              localStorage.setItem(
                `is_admin_cached_${currentUser.uid}`,
                makeAdmin ? "true" : "false"
              );
              localStorage.setItem(
                `is_real_admin_cached_${currentUser.uid}`,
                makeAdmin ? "true" : "false"
              );
              if (normEmail) {
                localStorage.setItem(
                  `is_admin_email_${normEmail}`,
                  makeAdmin ? "true" : "false"
                );
              }

              const localPhotoTs = Number(
                localStorage.getItem(`custom_user_photo_ts_${currentUser.uid}`) || 0
              );
              const isLocalPhotoDirty =
                localStorage.getItem(`custom_user_photo_dirty_${currentUser.uid}`) === "true";
              const rawDocPhotoTs = Number(data.photoUpdatedAt || 0);
              const docUpdatedAt = Number(data.updatedAt || 0);
              // If customPhotoURL exists on the doc but photoUpdatedAt was 0 (legacy/Admin update),
              // anchor its age to docUpdatedAt so an older sibling photo never overwrites a newer doc update.
              let docPhotoTs =
                rawDocPhotoTs > 0
                  ? rawDocPhotoTs
                  : customPhotoURL
                    ? docUpdatedAt
                    : 0;
              let effectiveRemotePhotoTs = docPhotoTs;
              const prevCachedPhotoBeforeSync =
                localStorage.getItem(`custom_user_photo_${currentUser.uid}`) || "";

              // Check if a sibling profile_* doc or Cloudflare Edge for the same email has a strictly newer photo.
              if (siblingProfile?.photoUrl) {
                const sibUrl = siblingProfile.photoUrl;
                const sibTs = Number(siblingProfile.photoTs || 0);
                const preferSibling =
                  !customPhotoURL ||
                  (sibTs > 0 && sibTs > Math.max(docPhotoTs, rawDocPhotoTs === 0 ? docUpdatedAt : 0)) ||
                  (sibTs === docPhotoTs &&
                    sibUrl.startsWith("data:image/") &&
                    !customPhotoURL.startsWith("data:image/"));
                if (preferSibling) {
                  customPhotoURL = sibUrl;
                  docPhotoTs = Math.max(docPhotoTs, sibTs);
                  effectiveRemotePhotoTs = docPhotoTs;
                  if (!isUnverifiedCacheMiss) {
                    shouldWritePhotoOnLogin = true;
                    photoTsToWrite = docPhotoTs || Date.now();
                  }
                }
              }

              const cachedLocalPhoto = prevCachedPhotoBeforeSync;
              const remoteHasPhoto = Boolean(customPhotoURL);

              // Only let a cached local photo overwrite a remote photo if the local photo was explicitly
              // saved on this device while offline (isLocalPhotoDirty === true) and has a newer timestamp!
              if (
                isLocalPhotoDirty &&
                cachedLocalPhoto &&
                localPhotoTs > 0 &&
                localPhotoTs > effectiveRemotePhotoTs &&
                cachedLocalPhoto !== customPhotoURL
              ) {
                customPhotoURL = cachedLocalPhoto;
                shouldWritePhotoOnLogin = true;
                photoTsToWrite = localPhotoTs;
                saveResolvedProfilePhotoToCache(
                  currentUser.uid,
                  normEmail,
                  customPhotoURL,
                  localPhotoTs,
                  { isPendingLocalUpload: false }
                );
              } else if (remoteHasPhoto) {
                saveResolvedProfilePhotoToCache(
                  currentUser.uid,
                  normEmail,
                  customPhotoURL,
                  effectiveRemotePhotoTs || Date.now(),
                  { isPendingLocalUpload: false }
                );
              } else if (isLocalPhotoDirty && cachedLocalPhoto) {
                customPhotoURL = cachedLocalPhoto;
                shouldWritePhotoOnLogin = true;
                photoTsToWrite = localPhotoTs || docUpdatedAt || Date.now();
                saveResolvedProfilePhotoToCache(
                  currentUser.uid,
                  normEmail,
                  customPhotoURL,
                  photoTsToWrite,
                  { isPendingLocalUpload: false }
                );
              } else if (!isUnverifiedCacheMiss) {
                saveResolvedProfilePhotoToCache(
                  currentUser.uid,
                  normEmail,
                  originalPhotoURL || "",
                  0,
                  { isPendingLocalUpload: false }
                );
              }

              // Mirror winning photo to Cloudflare Edge if it has a real photoUpdatedAt so Web & Phone always match
              if (
                normEmail &&
                customPhotoURL &&
                !isUnverifiedCacheMiss &&
                (docPhotoTs > 0 || shouldWritePhotoOnLogin)
              ) {
                pushEdgeProfilePhoto({
                  email: normEmail,
                  photoUrl: customPhotoURL,
                  displayName: savedName,
                  photoUpdatedAt: photoTsToWrite || docPhotoTs || Date.now(),
                }).catch(() => {});
              }

              if (hasRevealedSession && customPhotoURL !== prevCachedPhotoBeforeSync) {
                window.dispatchEvent(new Event("profilePhotoUpdated"));
              }
              if (savedName) {
                localStorage.setItem(
                  `custom_user_name_${currentUser.uid}`,
                  savedName
                );
                if (normEmail) {
                  localStorage.setItem(`custom_user_name_email_${normEmail}`, savedName);
                }
              }

              // Load saved theme from Firestore if present; otherwise keep device/cached theme
              if (data.theme === "dark" || data.theme === "light") {
                theme = data.theme;
              } else {
                theme = fallbackTheme;
              }
              hapticsEnabled =
                data.hapticsEnabled !== undefined
                  ? data.hapticsEnabled
                  : localStorage.getItem(`hapticsEnabled_${currentUser.uid}`) !== "false";
              notifications =
                data.notifications !== undefined
                  ? data.notifications
                  : localStorage.getItem(`notifications_${currentUser.uid}`) !== "false";
              if (data.keepScreenOnResetV2 === true) {
                keepScreenOn = data.keepScreenOn === true;
              } else {
                keepScreenOn = false;
              }
              if (data.performanceModeResetV2 === true) {
                performanceMode = data.performanceMode === true;
              } else {
                performanceMode = false;
              }
              isPrinterConnected = false;
            } else {
              // Brand new account OR first login on a second platform (e.g. Web UID when Phone UID already exists) OR re-creating after Admin deletion!
              // If !wasDeleted and a sibling profile for the same email already exists, inherit its role and settings so PC and Phones share the same account section.
              if (wasDeleted) {
                wipeLocalAccountCache(currentUser.uid, normEmail);
              }

              const freshGoogleName =
                googleProvider?.displayName ||
                (resolvedEmail ? resolvedEmail.split("@")[0] : "") ||
                resolvedName ||
                "User";
              const freshGooglePhoto =
                (!wasDeleted && siblingProfile?.photoUrl) ||
                googleProvider?.photoURL ||
                "";

              savedName = (!wasDeleted && siblingProfile?.displayName) || freshGoogleName;
              savedEmail = resolvedEmail;
              customPhotoURL = freshGooglePhoto;
              originalPhotoURL = freshGooglePhoto;
              photoTsToWrite =
                !wasDeleted && siblingProfile?.photoTs
                  ? siblingProfile.photoTs
                  : freshAccountTs;

              saveResolvedProfilePhotoToCache(
                currentUser.uid,
                normEmail,
                customPhotoURL,
                !wasDeleted && siblingProfile?.photoUrl ? photoTsToWrite : 0
              );
              if (savedName) {
                localStorage.setItem(`custom_user_name_${currentUser.uid}`, savedName);
                if (normEmail) {
                  localStorage.setItem(`custom_user_name_email_${normEmail}`, savedName);
                }
              }

              // Reset Firebase Auth's cached user profile if it still held an old custom displayName (e.g. from Account.tsx)
              updateProfile(currentUser, {
                displayName: savedName,
                ...(freshGooglePhoto.startsWith("data:") ? {} : { photoURL: freshGooglePhoto }),
              }).catch(() => {});

              makeAdmin = isOwner || (!wasDeleted && siblingProfile?.isAdmin === true);
              if (makeAdmin) {
                sessionStorage.setItem("adminAuth", "true");
              } else {
                sessionStorage.removeItem("adminAuth");
              }
              setIsAdmin(makeAdmin);
              setIsRealAdmin(makeAdmin);
              localStorage.setItem(
                `is_admin_cached_${currentUser.uid}`,
                makeAdmin ? "true" : "false"
              );
              localStorage.setItem(
                `is_real_admin_cached_${currentUser.uid}`,
                makeAdmin ? "true" : "false"
              );
              if (normEmail) {
                localStorage.setItem(
                  `is_admin_email_${normEmail}`,
                  makeAdmin ? "true" : "false"
                );
              }
              theme = (!wasDeleted && siblingProfile?.theme) ? siblingProfile.theme : systemDefaultTheme;
              hapticsEnabled = (!wasDeleted && siblingProfile?.hapticsEnabled !== undefined) ? siblingProfile.hapticsEnabled : true;
              notifications = (!wasDeleted && siblingProfile?.notifications !== undefined) ? siblingProfile.notifications : true;
              keepScreenOn = (!wasDeleted && siblingProfile?.keepScreenOn !== undefined) ? siblingProfile.keepScreenOn : false;
              performanceMode = (!wasDeleted && siblingProfile?.performanceMode !== undefined) ? siblingProfile.performanceMode : false;
              isPrinterConnected = false;

              recreatedAtRef.current = freshAccountTs;

              // Remove UID & email from deleted_accounts (WITHOUT merge:true so keys are truly deleted)
              if (deletedAt > 0 || deletedUidsMap[currentUser.uid] || (normEmail && deletedEmailsMap[normEmail])) {
                const nextDeletedUids = { ...deletedUidsMap };
                const nextDeletedEmails = { ...deletedEmailsMap };
                delete nextDeletedUids[currentUser.uid];
                if (normEmail) delete nextDeletedEmails[normEmail];
                setDoc(deletedListDoc, {
                  deletedUids: nextDeletedUids,
                  deletedEmails: nextDeletedEmails,
                  updatedAt: freshAccountTs,
                }).catch(() => {});
              }

              // Also ensure UID & email are removed from blocked_accounts if they were left over before deletion
              if (
                blockedUids.includes(currentUser.uid) ||
                (Boolean(normEmail) && blockedEmails.includes(normEmail))
              ) {
                const nextBlockedUids = blockedUids.filter((id) => id !== currentUser.uid);
                const nextBlockedEmails = blockedEmails.filter(
                  (em) => String(em).trim().toLowerCase() !== normEmail
                );
                setDoc(blockedListDoc, {
                  blockedUids: nextBlockedUids,
                  blockedEmails: nextBlockedEmails,
                  updatedAt: freshAccountTs,
                }).catch(() => {});
              }

              // Reset PIN attempts for the fresh account
              setDoc(doc(db, "settings", `attempts_${currentUser.uid}`), {
                failedCount: 0,
                lockedByAdmin: false,
                reason: "reset",
              }).catch(() => {});

              // Purge any other stale profile_* or attempts_* docs in settings with the same email (e.g. old Web/Mobile duplicate UID)
              if (normEmail && wasDeleted) {
                getDocsFromServer(collection(db, "settings"))
                  .catch(() => getDocs(collection(db, "settings")))
                  .then((settingsSnap) => {
                    settingsSnap.docs.forEach((d) => {
                      if (d.id.startsWith("profile_") && d.id !== `profile_${currentUser.uid}`) {
                        const dEmail = String(d.data()?.email || "").trim().toLowerCase();
                        if (dEmail === normEmail) {
                          const oldUid = d.id.replace("profile_", "");
                          deleteDoc(d.ref).catch(() => {});
                          deleteDoc(doc(db, "settings", `attempts_${oldUid}`)).catch(() => {});
                        }
                      }
                    });
                  })
                  .catch(() => {});
              }
            }

            // Write back synchronized values to local storage for the current session
            localStorage.setItem(`hapticsEnabled_${currentUser.uid}`, hapticsEnabled.toString());
            localStorage.setItem(`notifications_${currentUser.uid}`, notifications.toString());
            localStorage.setItem("notifications", notifications.toString());
            window.dispatchEvent(
              new CustomEvent("notificationsSettingChanged", {
                detail: { enabled: notifications },
              })
            );
            localStorage.setItem(`keepScreenOn_reset_v2_${currentUser.uid}`, "true");
            localStorage.setItem("keepScreenOn_reset_v2", "true");
            localStorage.setItem("keepScreenOn", keepScreenOn.toString());
            localStorage.setItem(`keepScreenOn_${currentUser.uid}`, keepScreenOn.toString());
            localStorage.setItem(`isPrinterConnected_${currentUser.uid}`, "false");
            window.dispatchEvent(new Event("keepScreenOnChanged"));

            // Apply theme and performance mode instantly and notify listeners
            applyAppTheme(theme, currentUser.uid);
            applyPerformanceMode(performanceMode, currentUser.uid);

            // Ensure customPhotoURL is NOT empty if currentUser has a photoURL
            if (!customPhotoURL && currentUser.photoURL) {
              customPhotoURL = currentUser.photoURL;
              if (
                !isUnverifiedCacheMiss &&
                (!docSnap?.exists() || !String(docSnap?.data()?.customPhotoURL || "").trim())
              ) {
                shouldWritePhotoOnLogin = true;
              }
            }

            // Pre-decode the final resolved profile photo before revealing the authenticated UI so the new photo renders on Frame 1
            await preloadProfileImage(customPhotoURL);
            revealAuthenticatedUser(customPhotoURL, savedName, savedEmail);

            if (skipProfileWriteRef.current || isUnverifiedCacheMiss) return;

            const writeNow = isCreatingFreshAccount
              ? Math.max(Date.now(), freshAccountTs)
              : Date.now();
            if (wasDeleted) {
              recreatedAtRef.current = writeNow;
            }

            // Save/update profile doc in Firestore (overwrite completely ONLY when recreating a deleted account so no stale fields survive)
            // Never overwrite an existing profile's customPhotoURL on routine login unless pushing a strictly newer photo or backfilling empty photo
            setDoc(
              profileDoc,
              {
                uid: currentUser.uid,
                email: savedEmail,
                ...(isCreatingFreshAccount || !docSnap?.data()?.displayName
                  ? { displayName: savedName }
                  : {}),
                ...(shouldWritePhotoOnLogin
                  ? {
                      customPhotoURL: customPhotoURL,
                      photoUpdatedAt: photoTsToWrite || writeNow,
                    }
                  : {}),
                isAdmin: makeAdmin,
                role: makeAdmin ? "admin" : "user",
                isBlocked: false,
                blockedAt: null,
                tempAdminAuth: false,
                theme,
                hapticsEnabled,
                notifications,
                keepScreenOn,
                keepScreenOnResetV2: true,
                performanceMode,
                performanceModeResetV2: true,
                isPrinterConnected,
                ...(isCreatingFreshAccount
                  ? {
                      createdAt: writeNow,
                      ...(wasDeleted ? { recreatedAt: writeNow } : {}),
                    }
                  : {}),
                ...(isCreatingFreshAccount || shouldWritePhotoOnLogin
                  ? { updatedAt: writeNow }
                  : {}),
                isOnline: true,
                lastActive: writeNow,
              },
              wasDeleted ? undefined : { merge: true }
            )
              .then(() => {
                profileConfirmedInDbRef.current = true;
              })
              .catch((e) => {
                console.warn(
                  "Failed to auto-update profile settings doc on login",
                  e
                );
              });

            setUser((prev) => {
              if (!prev || prev.uid !== currentUser.uid) return prev;
              return cloneUserWithLiveGetters(prev, {
                photoURL: customPhotoURL || originalPhotoURL || "",
                displayName: savedName,
                email: savedEmail,
              });
            });
            window.dispatchEvent(new Event("profilePhotoUpdated"));
          })
          .catch((err) => {
            clearTimeout(revealSafetyTimer);
            revealAuthenticatedUser();
            console.warn("Profile doc fetch bypassed", err);
          });

        const existingSessionStart = parseInt(
          localStorage.getItem("buzz_session_start_time") ||
            sessionStorage.getItem("sessionStartTime") ||
            "0",
          10
        );
        if (isFreshExplicitSignIn || !existingSessionStart) {
          const lastHandledLogoutAt = parseInt(
            localStorage.getItem("last_handled_forced_logout_at") || "0",
            10
          );
          const nextSessionStart = Math.max(
            Date.now(),
            (Number.isFinite(lastHandledLogoutAt) ? lastHandledLogoutAt : 0) + 1
          );
          sessionStorage.setItem("sessionStartTime", String(nextSessionStart));
          localStorage.setItem("buzz_session_start_time", String(nextSessionStart));
        } else {
          sessionStorage.setItem("sessionStartTime", String(existingSessionStart));
          localStorage.setItem("buzz_session_start_time", String(existingSessionStart));
        }

        // Apply user-specific cached theme if already saved locally; otherwise preserve current/device theme until Firestore responds
        const cachedUserTheme = localStorage.getItem(`theme_${currentUser.uid}`);
        if (cachedUserTheme === "dark" || cachedUserTheme === "light") {
          applyAppTheme(cachedUserTheme, currentUser.uid);
        }
      } else {
        setUser(null);
        setLoading(false);
        sessionStorage.removeItem("sessionStartTime");
        localStorage.removeItem("buzz_session_start_time");
        // Always enable animations by default on the Login screen when not signed in
        document.documentElement.classList.remove("performance-mode");
        window.dispatchEvent(
          new CustomEvent("performanceModeChanged", { detail: { enabled: false } })
        );
        // When not signed in, follow saved theme or device default OS theme
        const savedGlobal = localStorage.getItem("theme");
        const targetTheme =
          savedGlobal === "dark" || savedGlobal === "light"
            ? savedGlobal
            : getSystemDefaultTheme();
        const isDark = targetTheme === "dark";
        document.documentElement.classList.toggle("dark", isDark);
        updateStatusBarTheme(isDark);
      }
    });

    return () => unsubscribeAuth();
  }, []);

  // 1. Subscribe to profile and blocked_accounts to update isAdmin status, theme, custom photo, and enforce block/delete in real time
  useEffect(() => {
    if (!user) {
      setIsAdmin(false);
      setIsRealAdmin(false);
      return;
    }

    const refreshUserAvatar = () => {
      setUser((prev) => {
        if (!prev) return prev;
        return cloneUserWithLiveGetters(prev);
      });
    };

    window.addEventListener("profilePhotoUpdated", refreshUserAvatar);

    const profileDoc = doc(db, "settings", `profile_${user.uid}`);
    const unsubscribe = onSnapshot(
      profileDoc,
      (docSnap) => {
        const isOwner =
          String(user.email || "").trim().toLowerCase() === "suman.das.199972@gmail.com";
        let userIsRealAdmin = isOwner;

        if (docSnap.exists()) {
          profileConfirmedInDbRef.current = true;
          const data = docSnap.data();
          if (Number(data.recreatedAt || 0) > recreatedAtRef.current) {
            recreatedAtRef.current = Number(data.recreatedAt || 0);
          }
          const savedEmail = data.email || user.email || "";
          const isAcctOwner =
            isOwner ||
            String(savedEmail).trim().toLowerCase() === "suman.das.199972@gmail.com";

          const recentExplicitSignIn =
            isExplicitGoogleSignInRef.current ||
            Date.now() - Number(sessionStorage.getItem("explicit_google_signin_ts") || 0) < 30000;

          // If admin blocked this account, immediately sign them out and show the blocked message
          if (!isAcctOwner && data.isBlocked === true && !recentExplicitSignIn) {
            localStorage.setItem(`is_blocked_cached_${user.uid}`, "true");
            notifyAndEnforceBlockedLogout(BLOCKED_LOGIN_MESSAGE);
            return;
          }
          localStorage.removeItem(`is_blocked_cached_${user.uid}`);

          // Sync saved account theme from Firestore in real time
          if (data.theme === "dark" || data.theme === "light") {
            const currentApplied = document.documentElement.classList.contains("dark")
              ? "dark"
              : "light";
            if (
              currentApplied !== data.theme ||
              localStorage.getItem(`theme_${user.uid}`) !== data.theme
            ) {
              applyAppTheme(data.theme, user.uid);
            }
          }

          if (data.performanceModeResetV2 === true && data.performanceMode !== undefined) {
            const targetPerf = data.performanceMode === true;
            if (isPerformanceModeEnabled(user.uid) !== targetPerf) {
              applyPerformanceMode(targetPerf, user.uid);
            }
          }

          const localPhotoTs = Number(
            localStorage.getItem(`custom_user_photo_ts_${user.uid}`) || 0
          );
          const isLocalPhotoDirty =
            localStorage.getItem(`custom_user_photo_dirty_${user.uid}`) === "true";
          const remotePhotoTs = Number(data.photoUpdatedAt || 0);
          const remoteUpdatedAt = Number(data.updatedAt || 0);
          const prevPhoto =
            localStorage.getItem(`custom_user_photo_${user.uid}`) || "";
          const nextPhoto = String(data.customPhotoURL || "").trim();

          // Only reject a remote snapshot as stale if this device has an unsynced dirty local upload that is newer
          const isStalePhotoSnapshot =
            isLocalPhotoDirty &&
            localPhotoTs > 0 &&
            (remotePhotoTs > 0
              ? remotePhotoTs < localPhotoTs
              : remoteUpdatedAt < localPhotoTs);

          const isStaleNameSnapshot =
            isLocalPhotoDirty &&
            localPhotoTs > 0 &&
            remoteUpdatedAt > 0 &&
            remoteUpdatedAt < localPhotoTs;

          let profileIdentityChanged = false;
          if (!isStalePhotoSnapshot && data.customPhotoURL !== undefined) {
            if (nextPhoto !== prevPhoto || (remotePhotoTs > 0 && remotePhotoTs > localPhotoTs)) {
              if (nextPhoto) {
                saveResolvedProfilePhotoToCache(
                  user.uid,
                  savedEmail,
                  nextPhoto,
                  remotePhotoTs || remoteUpdatedAt || Date.now(),
                  { isPendingLocalUpload: false }
                );
                profileIdentityChanged = true;
              } else if (remotePhotoTs > 0 && remotePhotoTs >= localPhotoTs) {
                saveResolvedProfilePhotoToCache(
                  user.uid,
                  savedEmail,
                  "",
                  remotePhotoTs,
                  { isPendingLocalUpload: false }
                );
                profileIdentityChanged = true;
              }
            }
          }
          if (!isStaleNameSnapshot && typeof data.displayName === "string" && data.displayName.trim()) {
            const prevName =
              localStorage.getItem(`custom_user_name_${user.uid}`) || "";
            const nextName = data.displayName.trim();
            if (nextName !== prevName) {
              localStorage.setItem(`custom_user_name_${user.uid}`, nextName);
              const normSnapEmail = String(savedEmail || "").trim().toLowerCase();
              if (normSnapEmail) {
                localStorage.setItem(`custom_user_name_email_${normSnapEmail}`, nextName);
              }
              profileIdentityChanged = true;
            }
          }
          if (profileIdentityChanged) {
            window.dispatchEvent(new Event("profilePhotoUpdated"));
          }

          // If a legacy tempAdminAuth flag is present on a non-owner profile, clean it up in Firestore
          if (data.tempAdminAuth === true && !isAcctOwner) {
            userIsRealAdmin = false;
            setDoc(
              profileDoc,
              {
                isAdmin: false,
                role: "user",
                tempAdminAuth: false,
              },
              { merge: true }
            ).catch(() => {});
          } else {
            let profileIsAdmin = false;
            const normSnapEmailForRole = String(savedEmail || user.email || "").trim().toLowerCase();
            if (data.isAdmin !== undefined) {
              profileIsAdmin = data.isAdmin === true;
            } else if (data.role !== undefined) {
              profileIsAdmin = data.role === "admin";
            } else if (
              normSnapEmailForRole &&
              localStorage.getItem(`is_admin_email_${normSnapEmailForRole}`) === "true"
            ) {
              profileIsAdmin = true;
            } else {
              profileIsAdmin = isAcctOwner;
            }
            userIsRealAdmin = profileIsAdmin;
          }
        } else if (
          profileConfirmedInDbRef.current &&
          !isOwner &&
          !isExplicitGoogleSignInRef.current &&
          Date.now() - Number(sessionStorage.getItem("explicit_google_signin_ts") || 0) >= 30000
        ) {
          // Profile existed during this session and was just deleted from the database by an Admin
          skipProfileWriteRef.current = true;
          wipeLocalAccountCache(user.uid, user.email);
          notifyAndEnforceBlockedLogout(
            "Your account was deleted by an administrator. You can sign in again to create a new account."
          );
          return;
        } else if (!isOwner) {
          // Document not yet present in local cache before initial server write/fetch completes — preserve current cached admin state
          return;
        }
        const wasPreviouslyRealAdmin =
          localStorage.getItem(`is_real_admin_cached_${user.uid}`) === "true";
        localStorage.removeItem("tempAdminAuth");
        localStorage.removeItem(`tempAdminAuth_${user.uid}`);
        if (userIsRealAdmin) {
          sessionStorage.setItem("adminAuth", "true");
        } else if (wasPreviouslyRealAdmin) {
          // Only clear adminAuth if an account was actively demoted from Admin to normal User
          sessionStorage.removeItem("adminAuth");
          window.dispatchEvent(new Event("adminAuthChanged"));
        }
        setIsAdmin(userIsRealAdmin);
        setIsRealAdmin(userIsRealAdmin);
        localStorage.setItem(
          `is_admin_cached_${user.uid}`,
          userIsRealAdmin ? "true" : "false"
        );
        localStorage.setItem(
          `is_real_admin_cached_${user.uid}`,
          userIsRealAdmin ? "true" : "false"
        );
        const normSnapEmail = String(user.email || "").trim().toLowerCase();
        if (normSnapEmail) {
          localStorage.setItem(
            `is_admin_email_${normSnapEmail}`,
            userIsRealAdmin ? "true" : "false"
          );
        }
      },
      (err) => {
        console.warn("Profile listener error bypassed", err);
      }
    );

    const blockedDoc = doc(db, "settings", "blocked_accounts");
    const unsubscribeBlocked = onSnapshot(
      blockedDoc,
      (snap) => {
        const recentExplicitSignIn =
          isExplicitGoogleSignInRef.current ||
          Date.now() - Number(sessionStorage.getItem("explicit_google_signin_ts") || 0) < 30000;
        if (!snap.exists() || recentExplicitSignIn) return;
        const isOwner =
          String(user.email || "").trim().toLowerCase() === "suman.das.199972@gmail.com";
        if (isOwner) return;
        const data = snap.data();
        const blockedUids: string[] = Array.isArray(data?.blockedUids) ? data.blockedUids : [];
        const blockedEmails: string[] = Array.isArray(data?.blockedEmails)
          ? data.blockedEmails
          : [];
        const normEmail = String(user.email || "").trim().toLowerCase();
        if (
          blockedUids.includes(user.uid) ||
          (Boolean(normEmail) && blockedEmails.includes(normEmail))
        ) {
          localStorage.setItem(`is_blocked_cached_${user.uid}`, "true");
          notifyAndEnforceBlockedLogout(BLOCKED_LOGIN_MESSAGE);
        } else {
          localStorage.removeItem(`is_blocked_cached_${user.uid}`);
        }
      },
      () => {}
    );

    const deletedDoc = doc(db, "settings", "deleted_accounts");
    const unsubscribeDeleted = onSnapshot(
      deletedDoc,
      (snap) => {
        if (!snap.exists()) return;
        const isOwner =
          String(user.email || "").trim().toLowerCase() === "suman.das.199972@gmail.com";
        if (isOwner) return;
        const data = snap.data();
        const deletedUidsMap: Record<string, number> =
          data?.deletedUids && typeof data.deletedUids === "object" ? data.deletedUids : {};
        const deletedEmailsMap: Record<string, number> =
          data?.deletedEmails && typeof data.deletedEmails === "object"
            ? data.deletedEmails
            : {};
        const normEmail = String(user.email || "").trim().toLowerCase();
        const deletedAt = Math.max(
          Number(deletedUidsMap[user.uid]) || 0,
          normEmail ? Number(deletedEmailsMap[normEmail]) || 0 : 0
        );
        if (deletedAt > 0) {
          const explicitSignInTs = Number(
            sessionStorage.getItem("explicit_google_signin_ts") || "0"
          );
          const isMidExplicitSignIn =
            isExplicitGoogleSignInRef.current ||
            (explicitSignInTs > 0 && Date.now() - explicitSignInTs < 15000);
          if (!isMidExplicitSignIn && deletedAt > recreatedAtRef.current) {
            skipProfileWriteRef.current = true;
            wipeLocalAccountCache(user.uid, user.email);
            deleteDoc(doc(db, "settings", `profile_${user.uid}`)).catch(() => {});
            notifyAndEnforceBlockedLogout(
              "Your account was deleted by an administrator. You can sign in again to create a new account."
            );
          }
        }
      },
      () => {}
    );

    // Real-time sibling email listener: keeps Web (Google AI Studio) & Android UIDs synced to the exact same profile photo live
    const rawUserEmail = String(user.email || "").trim();
    const unsubscribeSiblings = rawUserEmail
      ? onSnapshot(
          query(collection(db, "settings"), where("email", "==", rawUserEmail)),
          (snap) => {
            const normSnapEmail = rawUserEmail.toLowerCase();
            let bestPhoto = "";
            let bestPhotoTs = 0;
            let bestName = "";
            let selfDocMaxTs = 0;
            let selfHasCustomPhoto = false;

            snap.docs.forEach((d) => {
              if (!d.id.startsWith("profile_")) return;
              const dData = d.data();
              const pUrl = String(dData?.customPhotoURL || "").trim();
              const rawPhotoTs = Number(dData?.photoUpdatedAt || 0);
              const docUpdatedTs = Number(dData?.updatedAt || dData?.createdAt || 0);
              const pTs = rawPhotoTs > 0 ? rawPhotoTs : pUrl ? docUpdatedTs : 0;

              if (d.id === `profile_${user.uid}`) {
                selfHasCustomPhoto = Boolean(pUrl);
                selfDocMaxTs = Math.max(rawPhotoTs, pUrl ? docUpdatedTs : 0);
              }

              if (pUrl && pTs > bestPhotoTs) {
                bestPhoto = pUrl;
                bestPhotoTs = pTs;
                if (typeof dData?.displayName === "string" && dData.displayName.trim()) {
                  bestName = dData.displayName.trim();
                }
              }
            });
            if (!bestPhoto || bestPhotoTs <= 0) return;
            // Never let an older sibling doc overwrite this UID's doc if this UID's doc was updated more recently
            if (selfHasCustomPhoto && bestPhotoTs < selfDocMaxTs) return;

            const currentLocalPhoto =
              localStorage.getItem(`custom_user_photo_${user.uid}`) || "";
            const currentLocalTs = Number(
              localStorage.getItem(`custom_user_photo_ts_${user.uid}`) || 0
            );
            if (
              bestPhotoTs > currentLocalTs ||
              (bestPhotoTs === currentLocalTs && bestPhoto !== currentLocalPhoto)
            ) {
              saveResolvedProfilePhotoToCache(
                user.uid,
                normSnapEmail,
                bestPhoto,
                bestPhotoTs,
                { isPendingLocalUpload: false }
              );
              if (bestName) {
                localStorage.setItem(`custom_user_name_${user.uid}`, bestName);
                localStorage.setItem(`custom_user_name_email_${normSnapEmail}`, bestName);
              }
              setDoc(
                doc(db, "settings", `profile_${user.uid}`),
                {
                  customPhotoURL: bestPhoto,
                  photoUpdatedAt: bestPhotoTs,
                  ...(bestName ? { displayName: bestName } : {}),
                },
                { merge: true }
              ).catch(() => {});
              pushEdgeProfilePhoto({
                email: normSnapEmail,
                photoUrl: bestPhoto,
                displayName: bestName,
                photoUpdatedAt: bestPhotoTs,
              }).catch(() => {});
              window.dispatchEvent(new Event("profilePhotoUpdated"));
            }
          },
          () => {}
        )
      : () => {};

    return () => {
      window.removeEventListener("profilePhotoUpdated", refreshUserAvatar);
      unsubscribe();
      unsubscribeBlocked();
      unsubscribeDeleted();
      unsubscribeSiblings();
    };
  }, [user?.uid]);

  // 2. Subscribe to failed attempts count & lock cause in Firestore (Non-Admins only!)
  useEffect(() => {
    if (!user) {
      setFailedAttempts(0);
      setLockedByAdmin(false);
      return;
    }

    // Admins have unlimited local tries and should never have their lockout state governed by Firestore
    if (isAdmin) {
      setFailedAttempts(0);
      setLockedByAdmin(false);
      return;
    }

    const attemptsDoc = doc(db, "settings", `attempts_${user.uid}`);
    const unsubscribe = onSnapshot(
      attemptsDoc,
      (docSnap) => {
        if (docSnap.exists()) {
          const data = docSnap.data();
          const count = data.failedCount || 0;
          const isAdminLocked =
            data.lockedByAdmin === true ||
            data.reason === "admin_lock" ||
            (count >= 3 && data.reason !== "failed_attempts");
          setFailedAttempts(count);
          setLockedByAdmin(isAdminLocked);
        } else {
          setFailedAttempts(0);
          setLockedByAdmin(false);
        }
      },
      (err) => {
        console.warn("Attempts subscription error bypassed", err);
      }
    );

    return () => unsubscribe();
  }, [user?.uid, isAdmin]);

  // Online/Presence heartbeat & active status management
  useEffect(() => {
    if (!user) return;

    const profileRef = doc(db, "settings", `profile_${user.uid}`);

    const updatePresence = (online: boolean) => {
      if (skipProfileWriteRef.current || !profileConfirmedInDbRef.current) return;
      setDoc(
        profileRef,
        {
          isOnline: online,
          lastActive: Date.now(),
        },
        { merge: true }
      ).catch(() => {});
    };

    const interval = setInterval(() => {
      if (document.visibilityState === "visible") {
        updatePresence(true);
      }
    }, 20000); // every 20 seconds

    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        updatePresence(false);
      } else {
        updatePresence(true);
      }
    };

    const handlePageHide = () => {
      updatePresence(false);
    };

    window.addEventListener("pagehide", handlePageHide);
    window.addEventListener("beforeunload", handlePageHide);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      clearInterval(interval);
      window.removeEventListener("pagehide", handlePageHide);
      window.removeEventListener("beforeunload", handlePageHide);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      updatePresence(false);
    };
  }, [user?.uid]);

  // Auto-cleanup temporary admin status on startup or when leaving admin session
  useEffect(() => {
    if (!user) return;

    const cleanupTempAdminIfNeeded = async () => {
      const hasTempFlag =
        localStorage.getItem(`tempAdminAuth_${user.uid}`) === "true" ||
        localStorage.getItem("tempAdminAuth") === "true";
      if (!hasTempFlag || sessionStorage.getItem("adminAuth") === "true") {
        return;
      }
      if (user.email === "suman.das.199972@gmail.com") {
        localStorage.removeItem("tempAdminAuth");
        localStorage.removeItem(`tempAdminAuth_${user.uid}`);
        return;
      }
      try {
        const profileRef = doc(db, "settings", `profile_${user.uid}`);
        const snap = await getDoc(profileRef);
        // Only demote if this user's Firestore profile explicitly has tempAdminAuth === true
        if (snap.exists() && snap.data()?.tempAdminAuth === true) {
          await setDoc(
            profileRef,
            {
              isAdmin: false,
              role: "user",
              tempAdminAuth: false,
            },
            { merge: true }
          );
        }
      } catch (err) {
        console.debug("Auto-cleanup temp admin status skipped:", err);
      } finally {
        localStorage.removeItem("tempAdminAuth");
        localStorage.removeItem(`tempAdminAuth_${user.uid}`);
      }
    };

    cleanupTempAdminIfNeeded();
    window.addEventListener("adminAuthChanged", cleanupTempAdminIfNeeded);
    return () => {
      window.removeEventListener("adminAuthChanged", cleanupTempAdminIfNeeded);
    };
  }, [user?.uid]);

  // 3. Subscribe to force security logout trigger (applies to ALL sessions, including admins)
  useEffect(() => {
    if (!user) return;

    const forceLogoutDoc = doc(db, "settings", "security_status");
    const unsubscribe = onSnapshot(
      forceLogoutDoc,
      (docSnap) => {
        if (docSnap.exists()) {
          const data = docSnap.data();
          const forcedLogoutAt = Number(data.forcedLogoutAt || 0);
          const sessionStart = parseInt(
            localStorage.getItem("buzz_session_start_time") ||
              sessionStorage.getItem("sessionStartTime") ||
              "0",
            10
          );
          const lastHandledForcedLogoutAt = parseInt(
            localStorage.getItem("last_handled_forced_logout_at") || "0",
            10
          );

          // Log out ALL active sessions (including admins) started prior to forcedLogoutAt
          if (
            shouldEnforceForcedLogout({
              forcedLogoutAt,
              sessionStart,
              lastHandledForcedLogoutAt,
              isAdmin,
            })
          ) {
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
            signOut();
          }
        }
      },
      (err) => {
        console.warn("Forced logout subscription error bypassed", err);
      }
    );

    return () => unsubscribe();
  }, [user?.uid, isAdmin]);

  // Security alert notifications & banners are handled centrally in App.tsx to prevent duplicate alerts

  const incrementFailedAttempts = async () => {
    if (!user) return;

    if (isAdmin) {
      // Admin gets unlimited tries without lockout or security alerts (never reaches 3)
      const nextFailedCount = (failedAttempts + 1) % 3;
      setFailedAttempts(nextFailedCount);
      await logActivity(
        "failed_login",
        `Admin entered incorrect security PIN.`,
        user.uid,
        user.displayName || "Anonymous User",
        user.email || "No email"
      );
      return;
    }

    // Non-admin user failed: up to 3 attempts before lockout & multi-admin security broadcast
    const nextFailedCount = failedAttempts + 1;
    setFailedAttempts(nextFailedCount);

    await logActivity(
      "failed_login",
      `Failed PIN login attempt. Attempt count: ${nextFailedCount}/3`,
      user.uid,
      user.displayName || "Anonymous User",
      user.email || "No email"
    );

    try {
      // Record attempts count in Firestore (explicitly marked as PIN failure)
      await setDoc(
        doc(db, "settings", `attempts_${user.uid}`),
        {
          failedCount: nextFailedCount,
          lockedByAdmin: false,
          reason: "failed_attempts",
        },
        { merge: true }
      );

      if (nextFailedCount >= 3) {
        const now = Date.now();
        const currentDeviceId = getDeviceId();
        const alertRef = doc(collection(db, "security_alerts"));
        markLocalSecurityAlertTriggered(alertRef.id);
        const alertMessage = `Security Alert! Non-Admin account "${
          user.displayName || user.email || "Anonymous Non-Admin"
        }" (${user.email || "no-email"}) failed 3 PIN attempts and has been locked out.`;
        const alertPayload = {
          id: alertRef.id,
          alertId: alertRef.id,
          deviceId: currentDeviceId,
          userId: user.uid,
          userUid: user.uid,
          userName: user.displayName || user.email || "Anonymous Non-Admin",
          userEmail: user.email || "no-email",
          timestamp: now,
          type: "failed_pin_lockout",
          reason: "Unauthorized admin panel login: 3 failed PIN attempts",
          message: alertMessage,
          acknowledgedBy: [user.uid],
        };
        await setDoc(alertRef, alertPayload);

        // Also update global_security_message with acknowledgedBy: [user.uid] so all admins on other devices get the modal overlay
        try {
          await setDoc(doc(db, "settings", "global_security_message"), {
            alertId: alertRef.id,
            deviceId: currentDeviceId,
            timestamp: now,
            type: "failed_pin_lockout",
            message: alertMessage,
            userUid: user.uid,
            userName: alertPayload.userName,
            userEmail: alertPayload.userEmail,
            acknowledgedBy: [user.uid],
          });
        } catch (msgErr) {
          console.debug("Could not write global security message:", msgErr);
        }

        publishCloudflareEvent({
          id: alertRef.id,
          kind: "security",
          severity: "high",
          title: "🚨 Security Lockout Alert",
          body: alertMessage,
          canonicalKey: `security_alert_${alertRef.id}`,
          targetAudience: "admins",
          realAdminsOnly: true,
          excludeOriginator: true,
          sourceUid: user.uid,
          sourceEmail: user.email || "",
          sourceDeviceId: currentDeviceId,
          timestamp: now,
        }).catch(() => {});

        // Log out immediately to remove their session access
        setTimeout(() => {
          signOut();
        }, 1500);
      }
    } catch (e) {
      console.warn("Failed to handle intruder lockout and forward alert:", e);
    }
  };

  const resetFailedAttempts = async () => {
    if (!user) return;
    setFailedAttempts(0);
    setLockedByAdmin(false);
    try {
      await setDoc(
        doc(db, "settings", `attempts_${user.uid}`),
        { failedCount: 0, lockedByAdmin: false, reason: "reset" },
        { merge: true }
      );
    } catch (e) {
      console.error("Failed to reset attempts in AuthContext:", e);
    }
  };

  const signOut = async () => {
    sessionStorage.removeItem("adminAuth");
    sessionStorage.removeItem("sessionStartTime");
    localStorage.removeItem("buzz_session_start_time");
    if (user && !skipProfileWriteRef.current && profileConfirmedInDbRef.current) {
      const profileRef = doc(db, "settings", `profile_${user.uid}`);
      const isTempAdmin =
        localStorage.getItem("tempAdminAuth") === "true" ||
        localStorage.getItem(`tempAdminAuth_${user.uid}`) === "true";
      try {
        await Promise.race([
          setDoc(
            profileRef,
            {
              isOnline: false,
              lastActive: Date.now(),
              ...(isTempAdmin
                ? {
                    isAdmin: false,
                    role: "user",
                    tempAdminAuth: false,
                  }
                : {}),
            },
            { merge: true }
          ),
          new Promise((resolve) => setTimeout(resolve, 800)),
        ]);
      } catch (err) {
        console.warn("Failed to set user offline during sign out:", err);
      }

      if (isTempAdmin) {
        localStorage.removeItem("tempAdminAuth");
        localStorage.removeItem(`tempAdminAuth_${user.uid}`);
      }
    }
    localStorage.removeItem("local_dev_bypass_user");
    localStorage.removeItem("theme");
    const sysTheme = getSystemDefaultTheme();
    document.documentElement.classList.toggle("dark", sysTheme === "dark");
    updateStatusBarTheme(sysTheme === "dark");
    window.dispatchEvent(new CustomEvent("themeChanged", { detail: { theme: sysTheme } }));
    setUser(null);
    setIsAdmin(false);
    setIsRealAdmin(false);

    if (Capacitor.isNativePlatform()) {
      try {
        await FirebaseAuthentication.signOut();
      } catch (e) {
        console.warn("Failed to sign out from Capacitor:", e);
      }
    }
    try {
      await firebaseSignOut(auth);
    } catch (e) {
      console.warn("Failed to sign out from Firebase Auth:", e);
    }
  };

  const signInWithGoogle = async () => {
    isExplicitGoogleSignInRef.current = true;
    try {
      sessionStorage.setItem("explicit_google_signin_ts", String(Date.now()));
      if (Capacitor.isNativePlatform()) {
        let result;
        try {
          result = await FirebaseAuthentication.signInWithGoogle();
        } catch (e: any) {
          const errorMsg = e?.message?.toLowerCase() || "";
          if (
            errorMsg.includes("credential manager") ||
            errorMsg.includes("no credentials available")
          ) {
            console.warn(
              "Credential manager issue or no credentials available, falling back to legacy Google Sign-In..."
            );
            result = await FirebaseAuthentication.signInWithGoogle({
              useCredentialManager: false,
            });
          } else {
            throw e;
          }
        }

        if (result.credential?.idToken) {
          const credential = GoogleAuthProvider.credential(
            result.credential.idToken
          );
          await signInWithCredential(auth, credential);
        }
      } else {
        const provider = new GoogleAuthProvider();
        await signInWithPopup(auth, provider);
      }

      const nowTs = Date.now();
      const lastHandledLogoutAt = parseInt(
        localStorage.getItem("last_handled_forced_logout_at") || "0",
        10
      );
      const nextSessionStart = Math.max(
        nowTs,
        (Number.isFinite(lastHandledLogoutAt) ? lastHandledLogoutAt : 0) + 1
      );
      sessionStorage.setItem("explicit_google_signin_ts", String(nowTs));
      sessionStorage.setItem("sessionStartTime", String(nextSessionStart));
      localStorage.setItem("buzz_session_start_time", String(nextSessionStart));

      // Immediately verify the signed-in user is not blocked before completing signInWithGoogle
      const signedInUser = auth.currentUser;
      if (signedInUser) {
        const providerEmail =
          signedInUser.email ||
          signedInUser.providerData?.find((p) => p.email)?.email ||
          "";
        const normEmail = providerEmail.trim().toLowerCase();
        const isOwner = normEmail === "suman.das.199972@gmail.com";

        if (!isOwner) {
          const [profSnap, blockedSnap, deletedSnap] = await Promise.all([
            fetchFreshDoc(doc(db, "settings", `profile_${signedInUser.uid}`)),
            fetchFreshDoc(doc(db, "settings", "blocked_accounts")),
            fetchFreshDoc(doc(db, "settings", "deleted_accounts")),
          ]);

          const deletedData = deletedSnap?.exists() ? deletedSnap.data() : null;
          const deletedUidsMap: Record<string, number> =
            deletedData?.deletedUids && typeof deletedData.deletedUids === "object"
              ? deletedData.deletedUids
              : {};
          const deletedEmailsMap: Record<string, number> =
            deletedData?.deletedEmails && typeof deletedData.deletedEmails === "object"
              ? deletedData.deletedEmails
              : {};
          const deletedAt = Math.max(
            Number(deletedUidsMap[signedInUser.uid]) || 0,
            normEmail ? Number(deletedEmailsMap[normEmail]) || 0 : 0
          );
          const docRecreatedAt = profSnap?.exists()
            ? Number(profSnap.data()?.recreatedAt || 0)
            : 0;
          const wasDeleted = deletedAt > 0 && docRecreatedAt <= deletedAt;

          const blockedData = blockedSnap?.exists() ? blockedSnap.data() : null;
          const blockedUpdatedAt = Number(blockedData?.updatedAt || 0);
          const blockedUids: string[] = Array.isArray(blockedData?.blockedUids)
            ? blockedData.blockedUids
            : [];
          const blockedEmails: string[] = Array.isArray(blockedData?.blockedEmails)
            ? blockedData.blockedEmails
            : [];
          const isBlocked =
            (!wasDeleted && profSnap?.exists() && profSnap.data()?.isBlocked === true) ||
            (!(wasDeleted && deletedAt >= blockedUpdatedAt) &&
              (blockedUids.includes(signedInUser.uid) ||
                (Boolean(normEmail) && blockedEmails.includes(normEmail))));

          if (isBlocked) {
            isExplicitGoogleSignInRef.current = false;
            sessionStorage.removeItem("explicit_google_signin_ts");
            localStorage.setItem(`is_blocked_cached_${signedInUser.uid}`, "true");
            await notifyAndEnforceBlockedLogout(BLOCKED_LOGIN_MESSAGE);
            throw new Error(BLOCKED_LOGIN_MESSAGE);
          }

          localStorage.removeItem(`is_blocked_cached_${signedInUser.uid}`);
        }
      }
    } catch (error: any) {
      isExplicitGoogleSignInRef.current = false;
      sessionStorage.removeItem("explicit_google_signin_ts");
      console.error("Google Sign-In Error:", error);
      throw error;
    } finally {
      setTimeout(() => {
        isExplicitGoogleSignInRef.current = false;
      }, 5000);
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        isAdmin,
        isRealAdmin,
        signOut,
        signInWithGoogle,
        failedAttempts,
        lockedByAdmin,
        incrementFailedAttempts,
        resetFailedAttempts,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
