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
  const cCode = String(centreCode || "").trim();
  const uClean = String(username || "").trim();
  const uKey = normUser(uClean);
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
  await set(ref(rtdb, `users/${uKey}`), {
    username: uClean,
    collegeName: cName,
    centreCode: cCode,
    email: cleanEmail,
    emailVerified: false,
    createdAt: now
  });
  await update(ref(rtdb, `centers/${cCode}/profile`), {
    collegeName: cName,
    centreCode: cCode,
    username: uClean,
    email: cleanEmail,
    updatedAt: now
  });

  currentSessionMeta = {
    username: uClean,
    collegeName: cName,
    centreCode: cCode,
    email: cleanEmail,
    emailVerified: false
  };
  setPortalSecurityHooks(currentSessionMeta);
  return currentSessionMeta;
}

export async function loginCenter(username, password) {
  const uClean = String(username || "").trim();
  const uKey = normUser(uClean);
  if (!uKey || !password) throw new Error("Username aur password dono zaroori hain.");

  const directEmail = uClean.includes("@") ? uClean : "";
  const primaryEmail = directEmail || toSyntheticEmail(uKey);

  let userCred = null;
  try {
    userCred = await signInWithEmailAndPassword(auth, primaryEmail, password);
  } catch (err) {
    const rtdbUser = directEmail ? null : await safeGet(`users/${uKey}`);
    const mappedEmail =
      rtdbUser?.email && String(rtdbUser.email).includes("@") ? String(rtdbUser.email).trim() : "";

    if (mappedEmail && mappedEmail !== primaryEmail) {
      userCred = await signInWithEmailAndPassword(auth, mappedEmail, password);
    } else if (rtdbUser && String(rtdbUser.password || "") === String(password)) {
      currentSessionMeta = {
        username: rtdbUser.username || uClean,
        collegeName: rtdbUser.collegeName || "GOVT. COLLEGE SAMPLA",
        centreCode: String(rtdbUser.centreCode || "819"),
        email: rtdbUser.email || "",
        emailVerified: Boolean(rtdbUser.emailVerified)
      };
      setPortalSecurityHooks(currentSessionMeta);
      return currentSessionMeta;
    } else {
      throw new Error(err?.message || "Invalid username or password.");
    }
  }

  const authedEmail = userCred?.user?.email || primaryEmail;
  const rtdbUser = (await safeGet(`users/${uKey}`)) || {};
  const centreCode = String(rtdbUser.centreCode || "819");
  const centreProf = (await safeGet(`centers/${centreCode}/profile`)) || {};

  currentSessionMeta = {
    username: rtdbUser.username || uClean,
    collegeName: centreProf.collegeName || rtdbUser.collegeName || "GOVT. COLLEGE SAMPLA",
    centreCode,
    email: authedEmail,
    emailVerified: Boolean(userCred?.user?.emailVerified || rtdbUser.emailVerified)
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

    const emailPrefix = String(user.email || "").split("@")[0];
    const uKey = normUser(currentSessionMeta?.username || emailPrefix || "pawan");
    const uData = (await safeGet(`users/${uKey}`)) || {};
    const centreCode = String(uData.centreCode || currentSessionMeta?.centreCode || "819");
    const centreProf = (await safeGet(`centers/${centreCode}/profile`)) || {};

    const profile = {
      username: uData.username || uKey,
      collegeName: centreProf.collegeName || uData.collegeName || currentSessionMeta?.collegeName || "GOVT. COLLEGE SAMPLA",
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
  const cCode = String(centreCode || currentSessionMeta?.centreCode || "819");
  const patch = { email: cleanEmail, emailUpdatedAt: new Date().toISOString() };
  if (uKey) { try { await update(ref(rtdb, `users/${uKey}`), patch); } catch (_) {} }
  if (cCode) { try { await update(ref(rtdb, `centers/${cCode}/profile`), patch); } catch (_) {} }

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
  if (uKey) { try { await set(ref(rtdb, `users/${uKey}/passwordUpdatedAt`), new Date().toISOString()); } catch (_) {} }
  return true;
}
