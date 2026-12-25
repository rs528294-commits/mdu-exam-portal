import { auth, rtdb } from "../config/firebase-config.js";
import { ref, get, set, update, push, onValue } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

let cachedCentreCode = null;

export async function getMyCentreCode() {
  if (cachedCentreCode) return cachedCentreCode;
  const user = auth.currentUser;
  if (!user) throw new Error("Not authenticated");
  const snap = await get(ref(rtdb, `users/${user.uid}/centreCode`));
  if (!snap.exists()) throw new Error("centreCode missing on user profile");
  cachedCentreCode = String(snap.val());
  return cachedCentreCode;
}

export async function centerRef(subPath = "") {
  const code = await getMyCentreCode();
  const clean = subPath.replace(/^\/+/, "");
  return ref(rtdb, clean ? `centers/${code}/${clean}` : `centers/${code}`);
}

export async function readCenterSection(section) {
  const snap = await get(await centerRef(section));
  return snap.exists() ? snap.val() : {};
}

export async function saveCenterRecord(section, key, data) {
  const target = key ? await centerRef(`${section}/${key}`) : push(await centerRef(section));
  const payload = { ...data, updatedAt: Date.now() };
  await set(target, payload);
  return key || target.key;
}

export async function patchCenterSection(section, patch) {
  await update(await centerRef(section), patch);
}

export function subscribeCenterSection(section, callback) {
  let unsub = () => {};
  centerRef(section).then((r) => {
    unsub = onValue(r, (snap) => callback(snap.exists() ? snap.val() : {}));
  });
  return () => unsub();
}
