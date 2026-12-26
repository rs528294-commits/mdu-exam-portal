import { auth, rtdb } from "../config/firebase-config.js";
import {
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  updatePassword,
  verifyBeforeUpdateEmail,
  sendEmailVerification,
  sendPasswordResetEmail
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  ref,
  get,
  set,
  update
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

let currentSessionMeta = null;

function normUser(u) {
  return String(u ?? "").trim().toLowerCase();
}

function toSyntheticEmail(username) {
  const clean = normUser(username).replace(/[^a-z0-9._-]/g, "");
  return `${clean || "center"}@mdu-portal.local`;
}

function setPortalSecurityHooks(profile) {
  if (!window.mduPortal) return;
  window.mduPortal.updateAccountEmail = (newEmail) =>
    updateAccountEmail(newEmail, { username: profile?.username, centreCode: profile?.centreCode });
  window.mduPortal.sendPasswordReset = (email) =>
    sendAccountPasswordReset(email || profile?.email);
  window.mduPortal.updateAccountPassword = (newPassword) =>
    updateAccountPassword(newPassword, profile?.username);
}

export async function loginCenter(username, password) {
  const uClean = String(username || "").trim();
  const uKey = normUser(uClean);
  if (!uKey || !password) throw new Error("Username aur password dono zaroori hain.");

  const userSnap = await get(ref(rtdb, `users/${uKey}`));
  const profile = userSnap.exists() ? userSnap.val() : null;

  const authEmail =
    (profile?.email && String(profile.email).includes("@") && !String(profile.email).endsWith("@mdu-portal.local"))
      ? String(profile.email).trim()
      : toSyntheticEmail(uKey);

  try {
    await signInWithEmailAndPassword(auth, authEmail, password);
  } catch (err) {
    if (profile && String(profile.password || "") === String(password)) {
      currentSessionMeta = {
        username: profile.username || uClean,
        collegeName: profile.collegeName || "GOVT. COLLEGE SAMPLA",
        centreCode: String(profile.centreCode || "819"),
        email: profile.email || "",
        emailVerified: Boolean(profile.emailVerified)
      };
      setPortalSecurityHooks(currentSessionMeta);
      return currentSessionMeta;
    }
    throw new Error(err?.message || "Invalid username or password.");
  }

  const centreCode = String(profile?.centreCode || "819");
  const centreSnap = await get(ref(rtdb, `centers/${centreCode}/profile`));
  const centreProf = centreSnap.exists() ? centreSnap.val() : {};

  currentSessionMeta = {
    username: profile?.username || uClean,
    collegeName: centreProf.collegeName || profile?.collegeName || "GOVT. COLLEGE SAMPLA",
    centreCode,
    email: auth.currentUser?.email || profile?.email || "",
    emailVerified: Boolean(auth.currentUser?.emailVerified || profile?.emailVerified)
  };
  setPortalSecurityHooks(currentSessionMeta);
  return currentSessionMeta;
}

export async function logoutCenter() {
  currentSessionMeta = null;
  await signOut(auth);
}

export function watchAuth(callback) {
  return onAuthStateChanged(auth, async (user) => {
    if (!user) {
      if (currentSessionMeta) {
        setPortalSecurityHooks(currentSessionMeta);
        return callback(currentSessionMeta);
      }
      return callback(null);
    }

    const emailPrefix = String(user.email || "").split("@")[0];
    const uKey = normUser(currentSessionMeta?.username || emailPrefix || "pawan");
    const userSnap = await get(ref(rtdb, `users/${uKey}`));
    const uData = userSnap.exists() ? userSnap.val() : {};
    const centreCode = String(uData.centreCode || currentSessionMeta?.centreCode || "819");

    const profile = {
      username: uData.username || uKey,
      collegeName: uData.collegeName || currentSessionMeta?.collegeName || "GOVT. COLLEGE SAMPLA",
      centreCode,
      email: user.email || uData.email || "",
      emailVerified: Boolean(user.emailVerified || uData.emailVerified)
    };
    currentSessionMeta = profile;
    setPortalSecurityHooks(profile);
    callback(profile);
  });
}

export async function updateAccountEmail(newEmail, { username, centreCode } = {}) {
  const cleanEmail = String(newEmail || "").trim();
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw new Error("Valid email address dalein.");
  }

  const user = auth.currentUser;
  let verificationSent = false;

  if (user) {
    if (user.email !== cleanEmail) {
      await verifyBeforeUpdateEmail(user, cleanEmail);
      verificationSent = true;
    } else if (!user.emailVerified) {
      await sendEmailVerification(user);
      verificationSent = true;
    }
  }

  const uKey = normUser(username || currentSessionMeta?.username || "");
  const cCode = String(centreCode || currentSessionMeta?.centreCode || "819");
  const patch = {
    email: cleanEmail,
    emailUpdatedAt: new Date().toISOString()
  };

  if (uKey) await update(ref(rtdb, `users/${uKey}`), patch);
  if (cCode) await update(ref(rtdb, `centers/${cCode}/profile`), patch);

  if (currentSessionMeta) {
    currentSessionMeta = { ...currentSessionMeta, email: cleanEmail };
  }

  return { email: cleanEmail, verificationSent };
}

export async function sendAccountPasswordReset(email) {
  const cleanEmail = String(email || "").trim();
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw new Error("Pehle valid email update/save karein.");
  }
  await sendPasswordResetEmail(auth, cleanEmail);
  return true;
}

export async function updateAccountPassword(newPassword, username = "") {
  const pass = String(newPassword || "");
  if (pass.length < 6) throw new Error("Password kam se kam 6 characters ka hona chahiye.");

  const user = auth.currentUser;
  if (!user) throw new Error("Active Firebase Auth session nahi mila. Dobara login karein.");

  await updatePassword(user, pass);

  const uKey = normUser(username || currentSessionMeta?.username || "");
  if (uKey) {
    await set(ref(rtdb, `users/${uKey}/passwordUpdatedAt`), new Date().toISOString());
  }
  return true;
}
