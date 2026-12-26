import { auth, rtdb } from "../config/firebase-config.js";
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  updatePassword,
  verifyBeforeUpdateEmail,
  sendEmailVerification,
  sendPasswordResetEmail
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { ref, get, set, update } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

let currentSessionMeta = null;

function normUser(u) {
  return String(u ?? "").trim().toLowerCase();
}

function normCentre(c, uKey = "") {
  const clean = String(c ?? "").trim();
  if (clean) return clean;
  if (uKey === "gckharkhoda") return "929";
  if (uKey === "pawan") return "819";
  return "";
}

function toSyntheticEmail(username) {
  const clean = normUser(username).replace(/[^a-z0-9._-]/g, "");
  return `${clean || "center"}@mdu-portal.local`;
}

async function safeGet(path) {
  try {
    const snap = await get(ref(rtdb, path));
    return snap.exists() ? snap.val() : null;
  } catch (_) {
    return null;
  }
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

export async function registerCenter({ collegeName, centreCode, username, email, password }) {
  const cName = String(collegeName || "").trim();
  const uClean = String(username || "").trim();
  const uKey = normUser(uClean);
  const cCode = normCentre(centreCode, uKey);
  const cleanEmail = String(email || "").trim() || toSyntheticEmail(uKey);
  const pass = String(password || "");

  if (!cName || !cCode || !uKey || !pass) {
    throw new Error("College Name, Centre Code, Username aur Password zaroori hain.");
  }
  if (pass.length < 6) {
    throw new Error("Password kam se kam 6 characters ka hona chahiye.");
  }

  const existing = await safeGet(`users/${uKey}`);
  if (existing) {
    throw new Error("Yeh username pehle se registered hai.");
  }

  const cred = await createUserWithEmailAndPassword(auth, cleanEmail, pass);
  try { await sendEmailVerification(cred.user); } catch (_) {}

  const now = new Date().toISOString();
  const profilePayload = {
    uid: cred.user.uid,
    username: uClean,
    userKey: uKey,
    collegeName: cName,
    centreCode: cCode,
    email: cleanEmail,
    emailVerified: false,
    createdAt: now
  };

  await Promise.all([
    set(ref(rtdb, `users/${uKey}`), profilePayload),
    set(ref(rtdb, `usersByUid/${cred.user.uid}`), { userKey: uKey, centreCode: cCode }),
    update(ref(rtdb, `centers/${cCode}/users/${uKey}/profile`), profilePayload)
  ]);

  currentSessionMeta = { ...profilePayload };
  setPortalSecurityHooks(currentSessionMeta);
  return currentSessionMeta;
}

export async function loginCenter(username, password) {
  const uClean = String(username || "").trim();
  const uKey = normUser(uClean);
  if (!uKey || !password) throw new Error("Username aur password dono zaroori hain.");

  const directEmail = uClean.includes("@") ? uClean : "";
  const rtdbUser = directEmail ? null : await safeGet(`users/${uKey}`);
  const mappedEmail =
    rtdbUser?.email && String(rtdbUser.email).includes("@") ? String(rtdbUser.email).trim() : "";
  const primaryEmail = directEmail || mappedEmail || toSyntheticEmail(uKey);

  let userCred = null;
  try {
    userCred = await signInWithEmailAndPassword(auth, primaryEmail, password);
  } catch (err) {
    const fallbackEmail = toSyntheticEmail(uKey);
    if (!directEmail && primaryEmail !== fallbackEmail) {
      try {
        userCred = await signInWithEmailAndPassword(auth, fallbackEmail, password);
      } catch (_) {}
    }
    if (!userCred) {
      throw new Error(err?.message || "Invalid username or password.");
    }
  }

  const uid = userCred.user.uid;
  const uidMap = await safeGet(`usersByUid/${uid}`);
  const resolvedKey = normUser(uidMap?.userKey || uKey);
  const uData = (await safeGet(`users/${resolvedKey}`)) || rtdbUser || {};
  const centreCode = normCentre(uData.centreCode || uidMap?.centreCode, resolvedKey);

  const now = new Date().toISOString();
  try {
    await update(ref(rtdb, `usersByUid/${uid}`), { userKey: resolvedKey, centreCode, lastLoginAt: now });
    if (resolvedKey && !uData.uid) {
      await update(ref(rtdb, `users/${resolvedKey}`), { uid });
    }
  } catch (_) {}

  const userCentreProf = centreCode
    ? (await safeGet(`centers/${centreCode}/users/${resolvedKey}/profile`)) || {}
    : {};

  currentSessionMeta = {
    uid,
    username: uData.username || resolvedKey || uClean,
    userKey: resolvedKey,
    collegeName: userCentreProf.collegeName || uData.collegeName || resolvedKey || uClean,
    centreCode,
    email: userCred.user.email || uData.email || primaryEmail,
    emailVerified: Boolean(userCred.user.emailVerified || uData.emailVerified)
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
      currentSessionMeta = null;
      return callback(null);
    }

    const uidMap = await safeGet(`usersByUid/${user.uid}`);
    const emailPrefix = normUser(String(user.email || "").split("@")[0]);
    const isSynthetic = String(user.email || "").endsWith("@mdu-portal.local");

    const uKey = normUser(
      uidMap?.userKey ||
      (currentSessionMeta?.uid === user.uid ? currentSessionMeta?.username : "") ||
      (isSynthetic ? emailPrefix : "")
    );

    const uData = uKey ? (await safeGet(`users/${uKey}`)) || {} : {};
    const centreCode = normCentre(uData.centreCode || uidMap?.centreCode, uKey);
    const userCentreProf = (centreCode && uKey)
      ? (await safeGet(`centers/${centreCode}/users/${uKey}/profile`)) || {}
      : {};

    const profile = {
      uid: user.uid,
      username: uData.username || uKey || user.email || "",
      userKey: uKey,
      collegeName: userCentreProf.collegeName || uData.collegeName || uKey || "Center Portal",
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
  if (!user) throw new Error("Pehle login karein.");

  let verificationSent = false;
  if (user.email !== cleanEmail) {
    await verifyBeforeUpdateEmail(user, cleanEmail);
    verificationSent = true;
  } else if (!user.emailVerified) {
    await sendEmailVerification(user);
    verificationSent = true;
  }

  const uKey = normUser(username || currentSessionMeta?.username || "");
  const cCode = normCentre(centreCode || currentSessionMeta?.centreCode, uKey);
  const patch = { email: cleanEmail, emailUpdatedAt: new Date().toISOString() };
  if (uKey) await update(ref(rtdb, `users/${uKey}`), patch);
  if (cCode && uKey) {
    try { await update(ref(rtdb, `centers/${cCode}/users/${uKey}/profile`), patch); } catch (_) {}
  }

  if (currentSessionMeta) currentSessionMeta = { ...currentSessionMeta, email: cleanEmail };
  return { email: cleanEmail, verificationSent };
}

export async function sendAccountPasswordReset(email) {
  const cleanEmail = String(email || "").trim();
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw new Error("Valid email address dalein.");
  }
  await sendPasswordResetEmail(auth, cleanEmail);
  return true;
}

export async function updateAccountPassword(newPassword, username = "") {
  const pass = String(newPassword || "");
  if (pass.length < 6) throw new Error("Password kam se kam 6 characters ka hona chahiye.");
  const user = auth.currentUser;
  if (!user) throw new Error("Active Firebase Auth session nahi mila.");
  await updatePassword(user, pass);

  const uKey = normUser(username || currentSessionMeta?.username || "");
  if (uKey) {
    try { await update(ref(rtdb, `users/${uKey}`), { passwordUpdatedAt: new Date().toISOString() }); } catch (_) {}
  }
  return true;
}
