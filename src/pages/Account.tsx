import React, { useState, useEffect, useRef } from "react";
import { motion, AnimatePresence } from "motion/react";
import {
  ArrowLeft,
  User,
  Camera,
  LogOut,
  CheckCircle,
  AlertTriangle,
  Save,
} from "lucide-react";
import { useNavigate } from "react-router-dom";
import {
  useAuth,
  getResolvedUserPhoto,
  getResolvedUserName,
  saveResolvedProfilePhotoToCache,
} from "../lib/AuthContext";
import { triggerHaptic } from "../lib/haptics";
import { updateProfile } from "firebase/auth";
import { compressProfileImage, readUncroppedImageDataUrl } from "../lib/imageUtils";
import { ImageCropperModal } from "../components/ImageCropperModal";
import { auth, db } from "../lib/firebase";
import { collection, doc, getDocs, getDocsFromServer, query, setDoc, where } from "firebase/firestore";
import { pushEdgeProfilePhoto } from "../lib/cloudflareEvents";
import { Capacitor } from "@capacitor/core";
import { Camera as CapCamera, CameraResultType, CameraSource } from "@capacitor/camera";

export function Account() {
  const navigate = useNavigate();
  const { user, signOut } = useAuth();

  const resolveCurrentName = () => getResolvedUserName(user, user?.displayName || "");
  const resolveCurrentPhoto = () => getResolvedUserPhoto(user, user?.photoURL || "");

  const [displayName, setDisplayName] = useState(resolveCurrentName);
  const [photoURL, setPhotoURL] = useState(resolveCurrentPhoto);
  const [savedDisplayName, setSavedDisplayName] = useState(resolveCurrentName);
  const [savedPhotoURL, setSavedPhotoURL] = useState(resolveCurrentPhoto);
  const [cropModalSrc, setCropModalSrc] = useState<string | null>(null);
  const [imageLoadError, setImageLoadError] = useState(false);
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (user) {
      const nextName = resolveCurrentName();
      const nextPhoto = resolveCurrentPhoto();
      setDisplayName(nextName);
      setPhotoURL(nextPhoto);
      setSavedDisplayName(nextName);
      setSavedPhotoURL(nextPhoto);
      setImageLoadError(false);
      try {
        localStorage.removeItem(`custom_user_raw_photo_${user.uid}`);
      } catch {}
    }
  }, [user?.uid]);

  const hasUnsavedPhotoRef = useRef(false);
  const hasUnsavedNameRef = useRef(false);
  const cropOpenRef = useRef(false);

  useEffect(() => {
    hasUnsavedPhotoRef.current = photoURL.trim() !== savedPhotoURL.trim();
    hasUnsavedNameRef.current = displayName.trim() !== savedDisplayName.trim();
    cropOpenRef.current = Boolean(cropModalSrc);
  }, [photoURL, savedPhotoURL, displayName, savedDisplayName, cropModalSrc]);

  useEffect(() => {
    const handleExternalProfileUpdate = () => {
      if (!user) return;
      const nextName = resolveCurrentName();
      const nextPhoto = resolveCurrentPhoto();
      setSavedDisplayName(nextName);
      setSavedPhotoURL(nextPhoto);
      // Never wipe unsaved edits or an active crop modal when a background sync fires
      if (!hasUnsavedPhotoRef.current && !cropOpenRef.current) {
        setPhotoURL(nextPhoto);
        setImageLoadError(false);
      }
      if (!hasUnsavedNameRef.current) {
        setDisplayName(nextName);
      }
    };
    window.addEventListener("profilePhotoUpdated", handleExternalProfileUpdate);
    return () =>
      window.removeEventListener("profilePhotoUpdated", handleExternalProfileUpdate);
  }, [user?.uid]);

  const handlePickImage = async () => {
    if (Capacitor.isNativePlatform()) {
      try {
        const photo = await CapCamera.getPhoto({
          quality: 90,
          allowEditing: false,
          resultType: CameraResultType.DataUrl,
          source: CameraSource.Photos,
          width: 1200,
          correctOrientation: true,
        });

        if (photo?.dataUrl) {
          setLoading(true);
          setError("");
          setSuccess("");
          try {
            const uncroppedUrl = await readUncroppedImageDataUrl(photo.dataUrl);
            setCropModalSrc(uncroppedUrl);
            triggerHaptic("light");
          } catch (compErr) {
            setCropModalSrc(photo.dataUrl);
            triggerHaptic("light");
          } finally {
            setLoading(false);
          }
        }
        return;
      } catch (nativeErr: any) {
        const msg = (nativeErr?.message || "").toLowerCase();
        // If the user cancelled or dismissed the picker, don't show an error
        if (
          msg.includes("cancelled") ||
          msg.includes("canceled") ||
          msg.includes("no image picked") ||
          msg.includes("user cancelled")
        ) {
          return;
        }
        console.warn("Native camera failed, falling back to file picker:", nativeErr);
      }
    }

    // Web or fallback
    document.getElementById("imageUpload")?.click();
  };

  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;

    setLoading(true);
    setError("");
    setSuccess("");

    const trimmedPhoto = photoURL.trim();
    const trimmedName = displayName.trim();
    const now = Date.now();

    try {
      const isPhotoTooLong =
        trimmedPhoto.length > 1500 || trimmedPhoto.startsWith("data:");

      saveResolvedProfilePhotoToCache(user.uid, user.email, trimmedPhoto, now, {
        isPendingLocalUpload: true,
      });

      try {
        const normUserEmail = String(user.email || "").trim().toLowerCase();
        if (trimmedName) {
          localStorage.setItem(`custom_user_name_${user.uid}`, trimmedName);
          if (normUserEmail) {
            localStorage.setItem(`custom_user_name_email_${normUserEmail}`, trimmedName);
          }
        } else {
          localStorage.removeItem(`custom_user_name_${user.uid}`);
          if (normUserEmail) {
            localStorage.removeItem(`custom_user_name_email_${normUserEmail}`);
          }
        }
      } catch (_) {}

      try {
        const cachedAccountsRaw = localStorage.getItem("admin_cached_accounts");
        if (cachedAccountsRaw) {
          const parsed = JSON.parse(cachedAccountsRaw);
          if (Array.isArray(parsed)) {
            const normUserEmail = String(user.email || "").trim().toLowerCase();
            const updatedAccounts = parsed.map((acc: any) => {
              const accEmail = String(acc?.email || "").trim().toLowerCase();
              if (
                acc?.uid === user.uid ||
                (Array.isArray(acc?.allUids) && acc.allUids.includes(user.uid)) ||
                (normUserEmail && accEmail === normUserEmail)
              ) {
                return {
                  ...acc,
                  displayName: trimmedName || acc.displayName,
                  customPhotoURL: trimmedPhoto || "",
                  photoUpdatedAt: now,
                  updatedAt: now,
                };
              }
              return acc;
            });
            localStorage.setItem(
              "admin_cached_accounts",
              JSON.stringify(updatedAccounts)
            );
          }
        }
      } catch (_) {}

      // Update in-memory user properties and baseline state immediately before async calls
      try {
        (user as any).displayName = trimmedName;
        (user as any).photoURL = trimmedPhoto;
      } catch (_) {}

      setSavedDisplayName(trimmedName);
      setSavedPhotoURL(trimmedPhoto);
      setDisplayName(trimmedName);
      setPhotoURL(trimmedPhoto);

      // Notify other views that profile photo was updated right away
      window.dispatchEvent(new Event("profilePhotoUpdated"));

      const authTarget = auth.currentUser || user;
      const authPromise = updateProfile(authTarget, {
        displayName: trimmedName,
        ...(isPhotoTooLong ? {} : { photoURL: trimmedPhoto || null }),
      }).catch((authErr) => {
        console.warn("Firebase Auth updateProfile non-fatal error:", authErr);
      });

      const profilePayload = {
        uid: user.uid,
        email: user.email || "",
        customPhotoURL: trimmedPhoto || "",
        photoUpdatedAt: now,
        displayName: trimmedName,
        updatedAt: now,
      };

      const dbPromise = setDoc(
        doc(db, "settings", `profile_${user.uid}`),
        profilePayload,
        { merge: true }
      )
        .then(() => {
          saveResolvedProfilePhotoToCache(user.uid, user.email, trimmedPhoto, now, {
            isPendingLocalUpload: false,
          });
        })
        .catch((dbErr) => {
          console.warn("Non-fatal: could not sync profile to Firestore immediately:", dbErr);
        });

      // Also sync the same customPhotoURL / photoUpdatedAt / displayName to any sibling profile_* docs
      // belonging to the exact same email (e.g. Web tidy-byte-g5xj8 UID vs Native Android buzz-8521 UID)
      // so the two platforms never overwrite each other with an older avatar!
      const normEmail = String(user.email || "").trim().toLowerCase();
      const rawEmail = String(user.email || "").trim();
      const edgePhotoPromise = normEmail
        ? pushEdgeProfilePhoto({
            email: normEmail,
            photoUrl: trimmedPhoto || "",
            displayName: trimmedName,
            photoUpdatedAt: now,
          })
        : Promise.resolve();

      const siblingSyncPromise = normEmail
        ? (async () => {
            try {
              const emailCandidates = Array.from(
                new Set([rawEmail, normEmail].filter(Boolean))
              );
              const updates: Promise<void>[] = [];
              const seenDocIds = new Set<string>([`profile_${user.uid}`]);
              for (const candidate of emailCandidates) {
                const targetQuery = query(
                  collection(db, "settings"),
                  where("email", "==", candidate)
                );
                const snap = await getDocsFromServer(targetQuery).catch(() =>
                  getDocs(targetQuery)
                );
                snap.docs.forEach((d) => {
                  if (d.id.startsWith("profile_") && !seenDocIds.has(d.id)) {
                    seenDocIds.add(d.id);
                    updates.push(
                      setDoc(
                        d.ref,
                        {
                          customPhotoURL: trimmedPhoto || "",
                          photoUpdatedAt: now,
                          displayName: trimmedName,
                          updatedAt: now,
                        },
                        { merge: true }
                      ).catch(() => {})
                    );
                  }
                });
              }
              if (updates.length > 0) {
                await Promise.all(updates);
              }
            } catch {}
          })()
        : Promise.resolve();

      const isOnline = typeof navigator === "undefined" || navigator.onLine !== false;
      await Promise.race([
        Promise.all([authPromise, dbPromise, edgePhotoPromise, siblingSyncPromise]),
        new Promise((resolve) => setTimeout(resolve, isOnline ? 6000 : 800)),
      ]);

      window.dispatchEvent(new Event("profilePhotoUpdated"));

      setSuccess("Profile updated successfully!");
      triggerHaptic("success");
    } catch (err: any) {
      console.error("Profile update error:", err);
      if (trimmedPhoto && localStorage.getItem(`custom_user_photo_${user?.uid}`) === trimmedPhoto) {
        setSuccess("Profile updated locally!");
        triggerHaptic("success");
      } else {
        setError(err.message || "Failed to update profile");
        triggerHaptic("error");
      }
    } finally {
      setLoading(false);
    }
  };

  const handleSignOut = async () => {
    triggerHaptic("heavy");
    await signOut();
    navigate("/");
  };

  const hasChanges =
    displayName.trim() !== savedDisplayName.trim() ||
    photoURL.trim() !== savedPhotoURL.trim();

  return (
    <motion.div
      initial={{ opacity: 0, y: 8, scale: 0.992 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{
        opacity: 0,
        y: -4,
        scale: 0.992,
        transition: { duration: 0.11, ease: [0.32, 0, 0.67, 0] },
      }}
      transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
      className="p-4 sm:p-6 max-w-lg mx-auto w-full pt-6 transform-gpu will-change-transform"
    >
      <div className="flex items-center justify-between mb-8">
        <div className="flex items-center gap-4">
          <motion.button
            whileHover={{ scale: 1.06, x: -1 }}
            whileTap={{ scale: 0.9 }}
            transition={{ type: "spring", stiffness: 500, damping: 24 }}
            onClick={() => {
              triggerHaptic("light");
              navigate(-1);
            }}
            className="w-10 h-10 flex-shrink-0 flex items-center justify-center bg-slate-200 dark:bg-slate-700 rounded-full shadow-sm transition-colors text-slate-700 dark:text-slate-200 border border-transparent outline-none pointer-events-auto cursor-pointer"
          >
            <ArrowLeft size={20} />
          </motion.button>
          <div>
            <h1 className="text-2xl font-black text-slate-800 dark:text-slate-100 tracking-tight">
              Profile
            </h1>
            <p className="text-sm font-medium text-slate-500 dark:text-slate-400">
              Settings & preferences
            </p>
          </div>
        </div>
        <motion.button
          whileHover={{ scale: 1.06 }}
          whileTap={{ scale: 0.9 }}
          transition={{ type: "spring", stiffness: 500, damping: 24 }}
          onClick={handleSignOut}
          className="w-12 h-12 flex items-center justify-center bg-red-50 dark:bg-red-500/10 hover:bg-red-100 dark:hover:bg-red-500/20 text-red-600 dark:text-red-400 rounded-2xl shadow-sm border border-red-100 dark:border-red-900/30 transition-colors cursor-pointer"
        >
          <LogOut size={22} className="ml-1" />
        </motion.button>
      </div>

      <motion.div
        initial={{ opacity: 0, y: 12, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ type: "spring", stiffness: 460, damping: 32, mass: 0.7 }}
        className="glass-panel p-6 sm:p-8 rounded-[2.5rem] shadow-2xl relative overflow-hidden"
      >
        <AnimatePresence mode="wait">
          {error && (
            <motion.div
              key="account-error-banner"
              initial={{ opacity: 0, height: 0, scale: 0.95 }}
              animate={{ opacity: 1, height: "auto", scale: 1 }}
              exit={{ opacity: 0, height: 0, scale: 0.95 }}
              className="bg-red-50 dark:bg-red-500/10 text-red-600 dark:text-red-400 p-4 rounded-2xl mb-6 flex items-start gap-3 border border-red-200 dark:border-red-500/20 shadow-sm"
            >
              <AlertTriangle size={20} className="shrink-0 mt-0.5" />
              <p className="text-sm font-medium">{error}</p>
            </motion.div>
          )}
          {success && (
            <motion.div
              key="account-success-banner"
              initial={{ opacity: 0, height: 0, scale: 0.95 }}
              animate={{ opacity: 1, height: "auto", scale: 1 }}
              exit={{ opacity: 0, height: 0, scale: 0.95 }}
              className="bg-emerald-50 dark:bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 p-4 rounded-2xl mb-6 flex items-start gap-3 border border-emerald-200 dark:border-emerald-500/20 shadow-sm"
            >
              <CheckCircle size={20} className="shrink-0 mt-0.5" />
              <p className="text-sm font-medium">{success}</p>
            </motion.div>
          )}
        </AnimatePresence>

        <form onSubmit={handleUpdate} className="flex flex-col items-center">
          <div className="relative mb-5">
            <motion.div
              whileHover={{ scale: 1.03 }}
              whileTap={{ scale: 0.95 }}
              transition={{ type: "spring", stiffness: 480, damping: 26 }}
              className="relative group cursor-pointer"
              onClick={handlePickImage}
            >
              <div className="w-32 h-32 rounded-full bg-indigo-50 dark:bg-indigo-900/20 flex items-center justify-center overflow-hidden border-4 border-white dark:border-slate-800 shadow-xl shadow-indigo-200/50 dark:shadow-none relative z-10 mx-auto">
                {photoURL && !imageLoadError ? (
                  <img
                    key={`${photoURL.length}_${photoURL.slice(-40)}`}
                    src={photoURL}
                    alt="Profile"
                    className="w-full h-full object-cover shrink-0 min-h-full min-w-full"
                    referrerPolicy="no-referrer"
                    onError={() => setImageLoadError(true)}
                  />
                ) : (
                  <User
                    size={48}
                    className="text-indigo-300 dark:text-indigo-700"
                  />
                )}
                <div className="absolute inset-0 bg-black/35 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                  <Camera className="text-white" size={30} />
                </div>
              </div>
              <input
                id="imageUpload"
                type="file"
                accept="image/*"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = ""; // Reset input so user can reselect the same file
                  if (file) {
                    if (file.size > 25000000) {
                      setError("Image must be less than 25MB");
                      triggerHaptic("error");
                      return;
                    }
                    setLoading(true);
                    setError("");
                    setSuccess("");
                    try {
                      const uncroppedUrl = await readUncroppedImageDataUrl(file);
                      setCropModalSrc(uncroppedUrl);
                      triggerHaptic("light");
                    } catch (err: any) {
                      console.error("Failed to read profile image:", err);
                      try {
                        const fallbackUrl = await compressProfileImage(file);
                        setPhotoURL(fallbackUrl);
                        setImageLoadError(false);
                      } catch {
                        setError("Could not process this image. Please choose another image file.");
                        triggerHaptic("error");
                      }
                    } finally {
                      setLoading(false);
                    }
                  }
                }}
              />
            </motion.div>
          </div>

          <div className="w-full space-y-1 text-center mb-8">
            <h2 className="text-xl font-bold text-slate-800 dark:text-slate-100">
              {savedDisplayName || user?.displayName || "Anonymous"}
            </h2>
            <p className="text-slate-500 text-sm font-medium">
              Tap image to update
            </p>
          </div>

          <div className="w-full space-y-6">
            <div>
              <label className="block text-xs font-bold text-slate-400 uppercase tracking-widest mb-2 pl-1">
                Display Name
              </label>
              <div className="relative">
                <input
                  type="text"
                  value={displayName}
                  onChange={(e) => {
                    setDisplayName(e.target.value);
                    setSuccess("");
                  }}
                  className="glass-input w-full !pl-12 py-4 text-base font-bold text-slate-800 dark:text-slate-100 shadow-sm transition-all focus:shadow-md"
                  placeholder="Enter your name"
                />
                <User
                  className="absolute left-4 top-1/2 -translate-y-1/2 text-indigo-400"
                  size={20}
                />
              </div>
            </div>

            <motion.button
              whileHover={hasChanges ? { scale: 1.02 } : {}}
              whileTap={hasChanges ? { scale: 0.98 } : {}}
              disabled={loading || !hasChanges}
              type="submit"
              className={`w-full font-bold tracking-wide rounded-2xl py-4 transition-all flex items-center justify-center gap-2 mt-4 
                ${
                  hasChanges
                    ? "bg-slate-900 dark:bg-indigo-600 hover:bg-slate-800 dark:hover:bg-indigo-700 text-white shadow-xl shadow-slate-900/20 dark:shadow-indigo-600/30"
                    : "bg-slate-100 dark:bg-slate-800/50 text-slate-400 cursor-not-allowed shadow-none"
                }`}
            >
              {loading ? (
                <span className="w-6 h-6 border-2 border-current border-t-transparent rounded-full animate-spin" />
              ) : (
                <>
                  <Save size={20} />
                  <span>{hasChanges ? "Save Changes" : "Saved"}</span>
                </>
              )}
            </motion.button>
          </div>
        </form>
      </motion.div>

      <ImageCropperModal
        isOpen={Boolean(cropModalSrc)}
        imageSrc={cropModalSrc}
        shape="circle"
        title="Adjust Profile Photo"
        targetSize={280}
        onClose={() => setCropModalSrc(null)}
        onConfirm={(croppedDataUrl) => {
          setPhotoURL(croppedDataUrl);
          setImageLoadError(false);
          setCropModalSrc(null);
          setError("");
          setSuccess("");
        }}
      />
    </motion.div>
  );
}
