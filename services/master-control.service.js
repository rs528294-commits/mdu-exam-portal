import { rtdb } from "../config/firebase-config.js";
import { ref, remove } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import {
  getMyCentreCode,
  readCenterSection,
  saveCenterRecord,
  subscribeCenterSection
} from "./center-db.service.js";

function toList(obj = {}) {
  return Object.entries(obj || {}).map(([id, data]) => ({
    id,
    ...(typeof data === "object" && data !== null ? data : { value: data })
  }));
}

function makeKey(prefix, rawName = "") {
  const slug = String(rawName || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 40);
  return `${prefix}_${slug || "item"}_${Date.now()}`;
}

export function normShift(shift = "Morning") {
  const s = String(shift || "Morning").trim().toLowerCase();
  return s.includes("even") || s === "e" ? "Evening" : "Morning";
}

export function frameKey(date, shift) {
  return `${String(date || "").trim()}_${normShift(shift).toLowerCase()}`;
}

export function subscribeSection(section, callback) {
  return subscribeCenterSection(section, (data) => callback(toList(data || {})));
}

export async function removeCenterRecord(section, id) {
  const centreCode = await getMyCentreCode();
  await remove(ref(rtdb, `centers/${centreCode}/${section}/${id}`));
}

/* STAFF MASTER & BENEFICIARY ID */
export function subscribeStaff(cb) {
  return subscribeSection("staff", (list) =>
    cb(list.sort((a, b) => String(a.Name ?? a.name ?? "").localeCompare(String(b.Name ?? b.name ?? ""))))
  );
}

export async function saveStaff({ id = "", name, designation, beneficiaryId = "", username = "" }) {
  const cleanName = String(name || "").trim();
  if (!cleanName) throw new Error("Staff Name required");
  const cleanBen = String(beneficiaryId || "").trim().toUpperCase();
  const key = id || makeKey("staff", cleanName);

  await saveCenterRecord("staff", key, {
    Username: username,
    Name: cleanName,
    Designation: String(designation || "").trim(),
    "Beneficiary ID": cleanBen
  });
  if (cleanBen) {
    await saveCenterRecord("staffBeneficiaries", key, {
      Username: username,
      Name: cleanName,
      Designation: String(designation || "").trim(),
      "Beneficiary ID": cleanBen
    });
  }
  return key;
}

export async function deleteStaff(id) {
  await removeCenterRecord("staff", id);
  try { await removeCenterRecord("staffBeneficiaries", id); } catch (_) {}
}

/* EXAM SCHEDULE */
export function subscribeSchedule(cb) {
  return subscribeSection("examSchedule", (list) =>
    cb(list.sort((a, b) => String(a.Date ?? a.date ?? "").localeCompare(String(b.Date ?? b.date ?? ""))))
  );
}

export async function saveScheduleItem({ id = "", date, shift, paperCode, subject = "", className = "", username = "" }) {
  const cleanDate = String(date || "").trim();
  const cleanCode = String(paperCode || "").replace(/[^0-9A-Za-z_-]/g, "").trim();
  if (!cleanDate || !cleanCode) throw new Error("Date aur Paper Code zaroori hain");
  const key = id || `sch_${cleanDate}_${cleanCode}`;
  await saveCenterRecord("examSchedule", key, {
    Username: username,
    Date: cleanDate,
    Shift: normShift(shift),
    "Paper Code": cleanCode,
    Subject: String(subject || "").trim(),
    Class: String(className || "").trim()
  });
  return key;
}

export function deleteScheduleItem(id) {
  return removeCenterRecord("examSchedule", id);
}

/* MODULE LOCKS (Date + Shift) */
export function subscribeFrameLocks(date, shift, cb) {
  return subscribeCenterSection(`locks/${frameKey(date, shift)}`, (data) =>
    cb({
      seating: false,
      memo: false,
      duty: false,
      attendance: false,
      billing: false,
      ...(data || {})
    })
  );
}

export async function saveFrameModuleLock(date, shift, moduleKey, locked, username = "") {
  await saveCenterRecord(`locks/${frameKey(date, shift)}`, moduleKey, {
    locked: Boolean(locked),
    updatedBy: username,
    updatedAt: new Date().toISOString()
  });
}

/* PAPER CODE LOCKS (Date + Shift + Paper Code) */
export function subscribeFrameCodeLocks(date, shift, cb) {
  return subscribeCenterSection(`codeLocks/${frameKey(date, shift)}`, (data) => cb(data || {}));
}

export async function saveFrameCodeLock(date, shift, paperCode, locked, username = "") {
  const code = String(paperCode || "").replace(/\.0$/, "").trim();
  if (!code) throw new Error("Paper Code required");
  await saveCenterRecord(`codeLocks/${frameKey(date, shift)}`, code, {
    locked: Boolean(locked),
    updatedBy: username,
    updatedAt: new Date().toISOString()
  });
}

/* STUDENTS COUNT & CUT-LIST DEDUP */
export async function getStudentsPreview(limit = 30) {
  const raw = await readCenterSection("students");
  const list = toList(raw || {});
  return { total: list.length, sample: list.slice(0, limit) };
}
