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

export function clearSessionContext() {
  cachedCentreCode = null;
  cachedUsername = null;
}

function resolveScheduleSections(section) {
  if (section === "schedule" || section === "examSchedule") {
    return ["examSchedule", "schedule"];
  }
  return [section];
}

function mergeSectionMaps(primaryVal, secondaryVal) {
  const hasPrimary = primaryVal && typeof primaryVal === "object";
  const hasSecondary = secondaryVal && typeof secondaryVal === "object";
  if (!hasPrimary && !hasSecondary) return null;
  return {
    ...(hasSecondary ? secondaryVal : {}),
    ...(hasPrimary ? primaryVal : {})
  };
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
    const emailPrefix = normUser(user.email.split("@")[0]);
    try {
      const directSnap = await get(ref(rtdb, `users/${emailPrefix}`));
      if (directSnap.exists() && directSnap.val()?.centreCode) {
        cachedCentreCode = String(directSnap.val().centreCode).trim();
        return cachedCentreCode;
      }
    } catch (_) {}

    try {
      const usersSnap = await get(ref(rtdb, "users"));
      if (usersSnap.exists()) {
        const allUsers = usersSnap.val() || {};
        const match = Object.values(allUsers).find(
          (u) =>
            u &&
            typeof u === "object" &&
            u.centreCode &&
            (normUser(u.username) === emailPrefix || normUser(u.email) === normUser(user.email))
        );
        if (match?.centreCode) {
          cachedCentreCode = String(match.centreCode).trim();
          return cachedCentreCode;
        }
      }
    } catch (_) {}
  }

  const uFallback = normUser(cachedUsername || portalProf?.username);
  if (uFallback === "gckharkhoda") return "929";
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
  const sections = resolveScheduleSections(section);

  if (sections.length === 1) {
    const snap = await get(ref(rtdb, `centers/${code}/${sections[0]}`));
    return snap.exists() ? snap.val() : null;
  }

  const [primarySnap, secondarySnap] = await Promise.all([
    get(ref(rtdb, `centers/${code}/${sections[0]}`)).catch(() => null),
    get(ref(rtdb, `centers/${code}/${sections[1]}`)).catch(() => null)
  ]);

  const primaryVal = primarySnap?.exists() ? primarySnap.val() : null;
  const secondaryVal = secondarySnap?.exists() ? secondarySnap.val() : null;
  return mergeSectionMaps(primaryVal, secondaryVal);
}

export function subscribeCenterSection(section, callback) {
  let active = true;
  const offFns = [];
  const sections = resolveScheduleSections(section);

  getMyCentreCode().then((code) => {
    if (!active) return;

    if (sections.length === 1) {
      const nodeRef = ref(rtdb, `centers/${code}/${sections[0]}`);
      const off = onValue(
        nodeRef,
        (snap) => {
          if (!active) return;
          callback(snap.exists() ? snap.val() : null);
        },
        (err) => {
          console.error(`[center-db] subscribe ${code}/${sections[0]} failed:`, err);
        }
      );
      offFns.push(off);
      return;
    }

    let primaryVal = null;
    let secondaryVal = null;
    let gotPrimary = false;
    let gotSecondary = false;

    const emitMerged = () => {
      if (!active) return;
      if (!gotPrimary && !gotSecondary) return;
      callback(mergeSectionMaps(primaryVal, secondaryVal));
    };

    const offPrimary = onValue(
      ref(rtdb, `centers/${code}/${sections[0]}`),
      (snap) => {
        primaryVal = snap.exists() ? snap.val() : null;
        gotPrimary = true;
        emitMerged();
      },
      (err) => {
        console.error(`[center-db] subscribe ${code}/${sections[0]} failed:`, err);
        gotPrimary = true;
        emitMerged();
      }
    );

    const offSecondary = onValue(
      ref(rtdb, `centers/${code}/${sections[1]}`),
      (snap) => {
        secondaryVal = snap.exists() ? snap.val() : null;
        gotSecondary = true;
        emitMerged();
      },
      (err) => {
        console.error(`[center-db] subscribe ${code}/${sections[1]} failed:`, err);
        gotSecondary = true;
        emitMerged();
      }
    );

    offFns.push(offPrimary, offSecondary);
  });

  return () => {
    active = false;
    while (offFns.length) {
      const fn = offFns.pop();
      if (typeof fn === "function") fn();
    }
  };
}

export async function saveCenterRecord(section, key, data) {
  const code = await getMyCentreCode();
  const targetSection = section === "schedule" ? "examSchedule" : section;
  await set(ref(rtdb, `centers/${code}/${targetSection}/${key}`), data);
}

export async function updateCenterRecord(section, key, patch) {
  const code = await getMyCentreCode();
  const targetSection = section === "schedule" ? "examSchedule" : section;
  await update(ref(rtdb, `centers/${code}/${targetSection}/${key}`), patch);
}

export async function deleteCenterRecord(section, key) {
  const code = await getMyCentreCode();
  const targetSection = section === "schedule" ? "examSchedule" : section;
  await remove(ref(rtdb, `centers/${code}/${targetSection}/${key}`));
}
