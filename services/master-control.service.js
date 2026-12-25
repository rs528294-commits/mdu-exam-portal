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

export function subscribeSection(section, callback) {
  return subscribeCenterSection(section, (data) => callback(toList(data || {})));
}

export async function removeCenterRecord(section, id) {
  const centreCode = await getMyCentreCode();
  await remove(ref(rtdb, `centers/${centreCode}/${section}/${id}`));
}

/* ---------- 1. STAFF MASTER ---------- */
export function subscribeStaff(cb) {
  return subscribeSection("staff", (list) =>
    cb(list.sort((a, b) => String(a.Name ?? a.name ?? "").localeCompare(String(b.Name ?? b.name ?? ""))))
  );
}

export async function saveStaff({ id = "", name, designation, mobile, category, username = "" }) {
  const cleanName = String(name || "").trim();
  if (!cleanName) throw new Error("Staff Name required");
  const key = id || makeKey("staff", cleanName);
  await saveCenterRecord("staff", key, {
    Username: username,
    Name: cleanName,
    Designation: String(designation || "").trim(),
    Mobile: String(mobile || "").trim(),
    Category: String(category || "").trim()
  });
  return key;
}

export function deleteStaff(id) {
  return removeCenterRecord("staff", id);
}

/* ---------- 2. STAFF BENEFICIARIES ---------- */
export function subscribeBeneficiaries(cb) {
  return subscribeSection("staffBeneficiaries", cb);
}

export async function saveBeneficiary({ id = "", name, bankName, accountNo, ifsc, pan, mobile, username = "" }) {
  const cleanName = String(name || "").trim();
  if (!cleanName) throw new Error("Beneficiary Name required");
  const key = id || makeKey("ben", cleanName);
  await saveCenterRecord("staffBeneficiaries", key, {
    Username: username,
    Name: cleanName,
    "Bank Name": String(bankName || "").trim(),
    "Account No": String(accountNo || "").trim(),
    IFSC: String(ifsc || "").trim().toUpperCase(),
    PAN: String(pan || "").trim().toUpperCase(),
    Mobile: String(mobile || "").trim()
  });
  return key;
}

export function deleteBeneficiary(id) {
  return removeCenterRecord("staffBeneficiaries", id);
}

/* ---------- 3. EXAM SCHEDULE ---------- */
export function subscribeSchedule(cb) {
  return subscribeSection("examSchedule", (list) =>
    cb(
      list.sort((a, b) =>
        String(a.Date ?? a.date ?? "").localeCompare(String(b.Date ?? b.date ?? ""))
      )
    )
  );
}

export async function saveScheduleItem({ id = "", date, shift, paperCode, subject, className, username = "" }) {
  const cleanDate = String(date || "").trim();
  const cleanCode = String(paperCode || "").trim();
  if (!cleanDate || !cleanCode) throw new Error("Date aur Paper Code zaroori hain");
  const key = id || makeKey("sch", `${cleanDate}_${cleanCode}`);
  await saveCenterRecord("examSchedule", key, {
    Username: username,
    Date: cleanDate,
    Shift: String(shift || "Morning").trim(),
    "Paper Code": cleanCode,
    Subject: String(subject || "").trim(),
    Class: String(className || "").trim()
  });
  return key;
}

export function deleteScheduleItem(id) {
  return removeCenterRecord("examSchedule", id);
}

/* ---------- 4. MODULE & PAPER CODE LOCKS ---------- */
export function subscribeLocks(cb) {
  return subscribeCenterSection("locks", (data) => cb(data || {}));
}

export async function toggleModuleLock(moduleKey, locked, username = "") {
  await saveCenterRecord("locks", moduleKey, {
    locked: Boolean(locked),
    updatedBy: username,
    updatedAt: new Date().toISOString()
  });
}

export function subscribeCodeLocks(cb) {
  return subscribeSection("codeLocks", cb);
}

export async function saveCodeLock({ id = "", paperCode, date, shift, locked, username = "" }) {
  const code = String(paperCode || "").trim();
  if (!code) throw new Error("Paper Code required");
  const key = id || makeKey("lock", `${date || "all"}_${code}`);
  await saveCenterRecord("codeLocks", key, {
    Username: username,
    "Paper Code": code,
    Date: String(date || "").trim(),
    Shift: String(shift || "").trim(),
    locked: Boolean(locked),
    updatedAt: new Date().toISOString()
  });
  return key;
}

export function deleteCodeLock(id) {
  return removeCenterRecord("codeLocks", id);
}

/* ---------- 5. STUDENTS COUNT PREVIEW ---------- */
export async function getStudentsPreview(limit = 30) {
  const raw = await readCenterSection("students");
  const list = toList(raw || {});
  return { total: list.length, sample: list.slice(0, limit) };
}
