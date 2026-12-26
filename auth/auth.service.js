import { auth, rtdb } from "../config/firebase-config.js";
import {
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  RecaptchaVerifier,
  signInWithPhoneNumber,
  linkWithPhoneNumber,
  PhoneAuthProvider,
  updatePassword,
  updateEmail
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  ref,
  get,
  set,
  update
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

let pendingConfirmation = null;
let recaptchaVerifier = null;
let recaptchaContainerId = "";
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
  window.mduPortal.sendPhoneOtp = (phone, containerId) => sendPhoneOtp(phone, containerId);
  window.mduPortal.verifyPhoneOtpAndSave = (otp, meta) =>
    verifyPhoneOtpAndSave(otp, { ...meta, username: profile?.username, centreCode: profile?.centreCode });
  window.mduPortal.updateAccountPassword = (newPassword) =>
    updateAccountPassword(newPassword, profile?.username);
}

export async function loginCenter(username, password) {
  const uClean = String(username || "").trim();
  const uKey = normUser(uClean);
  if (!uKey || !password) throw new Error("Username aur password dono zaroori hain.");

  // 1. Check RTDB Users / registry mapping if present
  const userSnap = await get(ref(rtdb, `users/${uKey}`));
  let profile = userSnap.exists() ? userSnap.val() : null;

  const authEmail =
    (profile?.email && String(profile.email).includes("@") && !String(profile.email).endsWith("@mdu-portal.local"))
      ? String(profile.email).trim()
      : toSyntheticEmail(uKey);

  try {
    await signInWithEmailAndPassword(auth, authEmail, password);
  } catch (err) {
    // Fallback for legacy RTDB credential check if Firebase Auth user not yet provisioned
    if (profile && String(profile.password || "") === String(password)) {
      currentSessionMeta = {
        username: profile.username || uClean,
        collegeName: profile.collegeName || "GOVT. COLLEGE SAMPLA",
        centreCode: String(profile.centreCode || "819"),
        email: profile.email || "",
        phone: profile.phone || ""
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
    phone: auth.currentUser?.phoneNumber || profile?.phone || ""
  };
  setPortalSecurityHooks(currentSessionMeta);
  return currentSessionMeta;
}

export async function logoutCenter() {
  pendingConfirmation = null;
  currentSessionMeta = null;
  if (recaptchaVerifier) {
    try { recaptchaVerifier.clear(); } catch (_) {}
    recaptchaVerifier = null;
  }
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
      phone: user.phoneNumber || uData.phone || ""
    };
    currentSessionMeta = profile;
    setPortalSecurityHooks(profile);
    callback(profile);
  });
}

export async function sendPhoneOtp(phoneE164, containerId = "recaptcha-otp-container") {
  const phone = String(phoneE164 || "").trim();
  if (!/^\+\d{10,15}$/.test(phone)) {
    throw new Error("Mobile number +91XXXXXXXXXX format mein dalein.");
  }

  if (!recaptchaVerifier || recaptchaContainerId !== containerId) {
    if (recaptchaVerifier) {
      try { recaptchaVerifier.clear(); } catch (_) {}
    }
    recaptchaVerifier = new RecaptchaVerifier(auth, containerId, { size: "normal" });
    recaptchaContainerId = containerId;
  }

  const user = auth.currentUser;
  if (user && typeof linkWithPhoneNumber === "function") {
    try {
      pendingConfirmation = await linkWithPhoneNumber(user, phone, recaptchaVerifier);
      return true;
    } catch (e) {
      // If already linked or provider conflict, fall back to signInWithPhoneNumber verification
      if (e?.code !== "auth/provider-already-linked" && e?.code !== "auth/credential-already-in-use") {
        pendingConfirmation = await signInWithPhoneNumber(auth, phone, recaptchaVerifier);
        return true;
      }
    }
  }

  pendingConfirmation = await signInWithPhoneNumber(auth, phone, recaptchaVerifier);
  return true;
}

export async function verifyPhoneOtpAndSave(otpCode, { email, phone, username, centreCode } = {}) {
  const code = String(otpCode || "").trim();
  const cleanEmail = String(email || "").trim();
  const cleanPhone = String(phone || "").trim();

  if (!cleanEmail || !cleanEmail.includes("@")) {
    throw new Error("Valid Email mandatory hai.");
  }
  if (!pendingConfirmation) {
    throw new Error("Pehle Send OTP dabayein.");
  }
  if (!/^\d{4,8}$/.test(code)) {
    throw new Error("Valid OTP dalein.");
  }

  await pendingConfirmation.confirm(code);

  const user = auth.currentUser;
  if (user && cleanEmail && user.email !== cleanEmail) {
    try {
      await updateEmail(user, cleanEmail);
    } catch (_) {
      // Keep profile email saved even if re-auth is needed for Auth email change
    }
  }

  const uKey = normUser(username || currentSessionMeta?.username || "");
  const cCode = String(centreCode || currentSessionMeta?.centreCode || "819");
  const patch = {
    email: cleanEmail,
    phone: cleanPhone,
    phoneVerified: true,
    updatedAt: new Date().toISOString()
  };

  if (uKey) await update(ref(rtdb, `users/${uKey}`), patch);
  if (cCode) await update(ref(rtdb, `centers/${cCode}/profile`), patch);

  if (currentSessionMeta) {
    currentSessionMeta = { ...currentSessionMeta, email: cleanEmail, phone: cleanPhone };
  }
  pendingConfirmation = null;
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

export { PhoneAuthProvider };
