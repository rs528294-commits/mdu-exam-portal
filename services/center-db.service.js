import { auth, rtdb } from "../config/firebase-config.js";
import {
  ref,
  get,
  set,
  update,
  remove,
  onValue
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

let cachedCentreCode = null;
let cachedUsername = null;

export function normUser(u) {
  return String(u ?? "").trim().toLowerCase();
}

export function normDateISO(val) {
  if (!val && val !== 0) return "";
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    return val.toISOString().slice(0, 10);
  }
  if (typeof val === "number" && val > 20000 && val < 100000) {
    const d = new Date(Math.round((val - 25569) * 86400 * 1000));
    return d.toISOString().slice(0, 10);
  }
  const s = String(val).trim();
  if (/^\d{5}$/.test(s)) {
    const serial = parseInt(s, 10);
    if (serial > 20000 && serial < 100000) {
      return new Date(Math.round((serial - 25569) * 86400 * 1000)).toISOString().slice(0, 10);
    }
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.slice(0, 10).match(/^(\d{2})[-\/](\d{2})[-\/](\d{4})$/);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  const parsed = new Date(s);
  return Number.isNaN(parsed.getTime()) ? s.slice(0, 10) : parsed.toISOString().slice(0, 10);
}

export function normShift(val) {
  const s = String(val ?? "Morning").trim().toLowerCase();
  return s.includes("even") || s === "e" ? "Evening" : "Morning";
}

export function cleanCode(val) {
  return String(val ?? "").replace(/\.0$/, "").replace(/[^0-9A-Za-z-]/g, "").trim();
}

export function isTruthy(v) {
  if (v === true || v === 1) return true;
  if (!v) return false;
  const s = String(v).trim().toLowerCase();
  return s === "true" || s === "1" || s === "yes";
}

export function makeFrameKey(dateStr, shiftStr) {
  return `${normDateISO(dateStr)}_${normShift(shiftStr)}`;
}

export function setSessionContext({ centreCode, username } = {}) {
  if (centreCode) cachedCentreCode = String(centreCode).trim();
  if (username) cachedUsername = String(username).trim();
}

export async function getMyCentreCode() {
  if (cachedCentreCode) return cachedCentreCode;
  const portalProf = window.mduPortal?.getProfile?.();
  if (portalProf?.centreCode) {
    cachedCentreCode = String(portalProf.centreCode).trim();
    return cachedCentreCode;
  }
  const user = auth.currentUser;
  if (user?.email) {
    const uKey = normUser(user.email.split("@")[0]);
    try {
      const snap = await get(ref(rtdb, `users/${uKey}`));
      if (snap.exists() && snap.val()?.centreCode) {
        cachedCentreCode = String(snap.val().centreCode).trim();
        return cachedCentreCode;
      }
    } catch (_) {}
  }
  return "819";
}

export function getMyUsername() {
  if (cachedUsername) return cachedUsername;
  const portalProf = window.mduPortal?.getProfile?.();
  if (portalProf?.username) return String(portalProf.username).trim();
  return "Pawan";
}

export async function readCenterSection(section) {
  const code = await getMyCentreCode();
  try {
    const snap = await get(ref(rtdb, `centers/${code}/${section}`));
    return snap.exists() ? snap.val() : null;
  } catch (_) {
    return null;
  }
}

export function subscribeCenterSection(section, callback) {
  let active = true;
  let offFn = null;

  getMyCentreCode().then((code) => {
    if (!active) return;
    const nodeRef = ref(rtdb, `centers/${code}/${section}`);
    offFn = onValue(
      nodeRef,
      (snap) => {
        if (!active) return;
        callback(snap.exists() ? snap.val() : null);
      },
      () => {
        if (active) callback(null);
      }
    );
  });

  return () => {
    active = false;
    if (typeof offFn === "function") offFn();
  };
}

export async function saveCenterRecord(section, key, data) {
  const code = await getMyCentreCode();
  await set(ref(rtdb, `centers/${code}/${section}/${key}`), data);
}

export async function updateCenterRecord(section, key, patch) {
  const code = await getMyCentreCode();
  await update(ref(rtdb, `centers/${code}/${section}/${key}`), patch);
}

export async function deleteCenterRecord(section, key) {
  const code = await getMyCentreCode();
  await remove(ref(rtdb, `centers/${code}/${section}/${key}`));
}
