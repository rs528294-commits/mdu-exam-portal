import { rtdb } from "../config/firebase-config.js";
import { ref, get, set, update, remove } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

export function safeKey(val) {
  return (val ?? "").toString().trim().toLowerCase().replace(/[.#$[\]/]/g, "_");
}

export function normShiftKey(shift) {
  const s = (shift || "Morning").toString().trim().toLowerCase();
  return s.includes("even") || s === "e" ? "Evening" : "Morning";
}

export function dateShiftKey(dateStr, shift) {
  const d = (dateStr || "").toString().trim().substring(0, 10);
  return `${d}_${normShiftKey(shift)}`;
}

export async function readPath(path) {
  const snap = await get(ref(rtdb, path));
  return snap.exists() ? snap.val() : null;
}

export async function writePath(path, data) {
  await set(ref(rtdb, path), data);
}

export async function patchPath(path, data) {
  await update(ref(rtdb, path), data);
}

export async function deletePath(path) {
  await remove(ref(rtdb, path));
}
