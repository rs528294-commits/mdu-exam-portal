import { ref, get, set, push, remove, onValue } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { rtdb } from "../config/firebase-config.js";
import {
  getMyCentreCode,
  getMyUsername,
  normDateISO,
  normShift,
  cleanCode,
  isTruthy,
  makeFrameKey,
  normUser
} from "./center-db.service.js";
import { saveMasterRoom, roomKeyFromName } from "./rooms.service.js";

export { makeFrameKey as frameKey, normShift };

export function normalizeQpid(val) {
  return cleanCode(val);
}

function userMatches(rowUser, targetUser) {
  const r = normUser(rowUser);
  const t = normUser(targetUser);
  if (!t || !r || r === "undefined") return true;
  return r === t;
}

function pickField(obj, keys) {
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null && String(obj[k]).trim() !== "") {
      return String(obj[k]).trim();
    }
  }
  const lowerMap = {};
  Object.entries(obj).forEach(([k, v]) => {
    lowerMap[String(k).toLowerCase().replace(/[^a-z0-9]/g, "")] = v;
  });
  for (const k of keys) {
    const ck = String(k).toLowerCase().replace(/[^a-z0-9]/g, "");
    if (lowerMap[ck] !== undefined && lowerMap[ck] !== null && String(lowerMap[ck]).trim() !== "") {
      return String(lowerMap[ck]).trim();
    }
  }
  return "";
}

// --- STAFF ---
export function subscribeStaff(callback, usernameFilter = "") {
  let active = true;
  let offFn = null;
  const targetUser = normUser(usernameFilter || getMyUsername());

  getMyCentreCode().then((code) => {
    if (!active) return;
    offFn = onValue(
      ref(rtdb, `centers/${code}/staff`),
      (snap) => {
        if (!active) return;
        const val = snap.exists() ? snap.val() : {};
        const list = Object.entries(val || {})
          .map(([id, s]) => ({
            id,
            Username: s?.Username ?? s?.username ?? "",
            Name: s?.Name ?? s?.name ?? "",
            Designation: s?.Designation ?? s?.designation ?? "Asstt.",
            "Beneficiary ID": String(s?.["Beneficiary ID"] ?? s?.beneficiaryId ?? "").trim().toUpperCase()
          }))
          .filter((s) => s.Name && (!targetUser || !s.Username || userMatches(s.Username, targetUser)));
        list.sort((a, b) => a.Name.localeCompare(b.Name));
        callback(list);
      },
      () => { if (active) callback([]); }
    );
  });

  return () => { active = false; offFn?.(); };
}

export async function saveStaff({ id, name, designation, beneficiaryId, username }) {
  const cleanName = String(name || "").trim();
  if (!cleanName) throw new Error("Staff name zaroori hai.");
  const code = await getMyCentreCode();
  const user = String(username || getMyUsername() || "Pawan").trim();
  const ben = String(beneficiaryId || "").trim().toUpperCase();
  const desig = String(designation || "Asstt.").trim();

  const payload = {
    Username: user,
    username: user,
    Name: cleanName,
    name: cleanName,
    Designation: desig,
    designation: desig,
    "Beneficiary ID": ben,
    beneficiaryId: ben,
    updatedAt: new Date().toISOString()
  };

  if (id) {
    await set(ref(rtdb, `centers/${code}/staff/${id}`), payload);
    return id;
  }
  const newRef = push(ref(rtdb, `centers/${code}/staff`));
  await set(newRef, payload);
  return newRef.key;
}

export async function deleteStaff(id) {
  if (!id) return;
  const code = await getMyCentreCode();
  await remove(ref(rtdb, `centers/${code}/staff/${id}`));
}

// --- SCHEDULE (merges examSchedule + schedule) ---
function mapScheduleNode(val, sourceNode, targetUser) {
  if (!val || typeof val !== "object") return [];
  return Object.entries(val)
    .filter(([, s]) => s && typeof s === "object")
    .map(([id, s]) => ({
      id,
      _node: sourceNode,
      Username: s?.Username ?? s?.username ?? "",
      "Paper Code": normalizeQpid(s?.["Paper Code"] ?? s?.paperCode ?? s?.code ?? ""),
      "Exam Date": normDateISO(s?.["Exam Date"] ?? s?.Date ?? s?.date ?? s?.examDate ?? ""),
      Shift: normShift(s?.Shift ?? s?.shift ?? "Morning"),
      Class: String(s?.Class ?? s?.className ?? s?.Course ?? s?.course ?? "").trim(),
      Semester: String(s?.Semester ?? s?.semester ?? s?.Sem ?? s?.sem ?? "").trim(),
      Subject: String(s?.Subject ?? s?.subject ?? s?.["Subject Name"] ?? "").trim()
    }))
    .filter((s) => s["Paper Code"] && (!targetUser || !s.Username || userMatches(s.Username, targetUser)));
}

export function subscribeSchedule(callback, usernameFilter = "") {
  let active = true;
  let offExam = null;
  let offSched = null;
  const targetUser = normUser(usernameFilter || getMyUsername());

  let examRows = [];
  let schedRows = [];
  let gotExam = false;
  let gotSched = false;

  const emitMerged = () => {
    if (!active || (!gotExam && !gotSched)) return;
    const map = new Map();

    for (const row of examRows) {
      const key = `${row["Paper Code"]}__${row["Exam Date"]}__${row.Shift.toLowerCase()}`;
      map.set(key, row);
    }
    for (const row of schedRows) {
      const key = `${row["Paper Code"]}__${row["Exam Date"]}__${row.Shift.toLowerCase()}`;
      const prev = map.get(key);
      map.set(key, {
        ...(prev || {}),
        ...row,
        Class: row.Class || prev?.Class || "",
        Semester: row.Semester || prev?.Semester || "",
        Subject: row.Subject || prev?.Subject || ""
      });
    }

    const list = Array.from(map.values()).sort(
      (a, b) =>
        a["Exam Date"].localeCompare(b["Exam Date"]) ||
        a.Shift.localeCompare(b.Shift) ||
        a["Paper Code"].localeCompare(b["Paper Code"])
    );
    callback(list);
  };

  getMyCentreCode().then((code) => {
    if (!active) return;

    offExam = onValue(
      ref(rtdb, `centers/${code}/examSchedule`),
      (snap) => {
        if (!active) return;
        examRows = mapScheduleNode(snap.exists() ? snap.val() : {}, "examSchedule", targetUser);
        gotExam = true;
        emitMerged();
      },
      () => {
        if (!active) return;
        gotExam = true;
        emitMerged();
      }
    );

    offSched = onValue(
      ref(rtdb, `centers/${code}/schedule`),
      (snap) => {
        if (!active) return;
        schedRows = mapScheduleNode(snap.exists() ? snap.val() : {}, "schedule", targetUser);
        gotSched = true;
        emitMerged();
      },
      () => {
        if (!active) return;
        gotSched = true;
        emitMerged();
      }
    );
  });

  return () => {
    active = false;
    offExam?.();
    offSched?.();
  };
}

export async function saveScheduleItem({ id, paperCode, date, shift, className, semester, subject, username }) {
  const qpid = normalizeQpid(paperCode);
  const dt = normDateISO(date);
  const sh = normShift(shift);
  if (!qpid || !dt) throw new Error("QPID aur Exam Date zaroori hain.");
  const code = await getMyCentreCode();
  const user = String(username || getMyUsername() || "Pawan").trim();
  const sem = String(semester || "").trim().replace(/^sem[-\s]*/i, "");

  const payload = {
    Username: user,
    username: user,
    "Paper Code": qpid,
    paperCode: qpid,
    "Exam Date": dt,
    date: dt,
    Shift: sh,
    shift: sh,
    Class: String(className || "").trim(),
    Semester: sem,
    semester: sem,
    Subject: String(subject || "").trim(),
    updatedAt: new Date().toISOString()
  };

  if (id) {
    const targetNode = String(id).startsWith("examSchedule_") ? "examSchedule" : "schedule";
    await set(ref(rtdb, `centers/${code}/${targetNode}/${id}`), payload);
    return id;
  }
  const key = `${normUser(user)}_${dt}_${sh.toLowerCase()}_${qpid}`.replace(/[^a-z0-9_-]/gi, "_");
  await set(ref(rtdb, `centers/${code}/schedule/${key}`), payload);
  return key;
}

export async function deleteScheduleItem(id) {
  if (!id) return;
  const code = await getMyCentreCode();
  await Promise.all([
    remove(ref(rtdb, `centers/${code}/schedule/${id}`)).catch(() => null),
    remove(ref(rtdb, `centers/${code}/examSchedule/${id}`)).catch(() => null)
  ]);
}

// --- LOCKS ---
export function subscribeFrameLocks(dateStr, shiftStr, callback) {
  let active = true;
  let offFn = null;
  const fk = makeFrameKey(dateStr, shiftStr);

  getMyCentreCode().then((code) => {
    if (!active) return;
    offFn = onValue(ref(rtdb, `centers/${code}/locks/${fk}`), (snap) => {
      if (!active) return;
      const raw = snap.exists() ? snap.val() || {} : {};
      const out = {};
      ["seating", "memo", "duty", "attendance", "billing"].forEach((k) => {
        out[k] = { locked: isTruthy(raw[k] ?? raw?.[k]?.locked) };
      });
      callback(out);
    });
  });

  return () => { active = false; offFn?.(); };
}

export async function saveFrameModuleLock(dateStr, shiftStr, moduleKey, isLocked, username = "") {
  const code = await getMyCentreCode();
  const fk = makeFrameKey(dateStr, shiftStr);
  const mod = String(moduleKey || "").trim().toLowerCase();
  const user = String(username || getMyUsername() || "Pawan").trim();
  const lockedVal = Boolean(isLocked);
  await set(ref(rtdb, `centers/${code}/locks/${fk}/${mod}`), {
    locked: lockedVal,
    updatedBy: user,
    updatedAt: new Date().toISOString()
  });
  await set(ref(rtdb, `centers/${code}/locks/${fk}/date`), normDateISO(dateStr));
  await set(ref(rtdb, `centers/${code}/locks/${fk}/shift`), normShift(shiftStr));
  await set(ref(rtdb, `centers/${code}/locks/${fk}/username`), user);
  await set(ref(rtdb, `centers/${code}/locks/${fk}/updatedAt`), new Date().toISOString());
}

export function subscribeFrameCodeLocks(dateStr, shiftStr, callback) {
  let active = true;
  let offFn = null;
  const fk = makeFrameKey(dateStr, shiftStr);

  getMyCentreCode().then((code) => {
    if (!active) return;
    offFn = onValue(ref(rtdb, `centers/${code}/codeLocks/${fk}`), (snap) => {
      if (!active) return;
      const raw = snap.exists() ? snap.val() || {} : {};
      const out = {};
      Object.entries(raw).forEach(([k, v]) => {
        const clean = normalizeQpid(k);
        if (clean) out[clean] = { locked: isTruthy(typeof v === "object" ? v?.locked : v) };
      });
      callback(out);
    });
  });

  return () => { active = false; offFn?.(); };
}

export async function saveFrameCodeLock(dateStr, shiftStr, paperCode, isLocked, username = "") {
  const code = await getMyCentreCode();
  const fk = makeFrameKey(dateStr, shiftStr);
  const qpid = normalizeQpid(paperCode);
  if (!qpid) throw new Error("QPID zaroori hai.");
  await set(ref(rtdb, `centers/${code}/codeLocks/${fk}/${qpid}`), {
    locked: Boolean(isLocked),
    username: String(username || getMyUsername() || "Pawan").trim(),
    updatedAt: new Date().toISOString()
  });
}

const TRASH_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function isTrashExpired(item) {
  const exp = Date.parse(item?.expiresAt || "");
  if (Number.isFinite(exp)) return Date.now() >= exp;
  const del = Date.parse(item?.deletedAt || "");
  if (Number.isFinite(del)) return Date.now() - del >= TRASH_TTL_MS;
  return false;
}

export async function purgeExpiredTrash(section = "") {
  const code = await getMyCentreCode();
  const sections = section ? [section] : ["students", "staff", "rooms", "schedule", "examSchedule"];
  let purged = 0;
  for (const sec of sections) {
    const snap = await get(ref(rtdb, `centers/${code}/trash/${sec}`)).catch(() => null);
    if (!snap?.exists()) continue;
    const val = snap.val() || {};
    for (const [key, item] of Object.entries(val)) {
      if (isTrashExpired(item)) {
        await remove(ref(rtdb, `centers/${code}/trash/${sec}/${key}`)).catch(() => null);
        purged++;
      }
    }
  }
  return purged;
}

export async function moveRecordsToTrash(section, recordsMap = {}, reason = "", batchId = "") {
  const code = await getMyCentreCode();
  const user = String(getMyUsername() || "Pawan").trim();
  const now = new Date();
  const deletedAt = now.toISOString();
  const expiresAt = new Date(now.getTime() + TRASH_TTL_MS).toISOString();
  const resolvedBatch = batchId || `${section}_${reason || "manual"}_${now.toISOString().slice(0, 16).replace(/[:T]/g, "-")}`;
  let moved = 0;

  for (const [recordId, data] of Object.entries(recordsMap || {})) {
    if (!recordId || !data) continue;
    const safeId = String(recordId).replace(/[.#$/\[\]]/g, "_");
    const trashKey = `${safeId}__${Date.now()}_${moved}`;
    await set(ref(rtdb, `centers/${code}/trash/${section}/${trashKey}`), {
      id: recordId,
      section,
      batchId: resolvedBatch,
      data,
      reason,
      deletedBy: user,
      deletedAt,
      expiresAt
    });
    await remove(ref(rtdb, `centers/${code}/${section}/${recordId}`)).catch(() => null);
    moved++;
  }
  return moved;
}

export async function listTrashItems(section = "") {
  await purgeExpiredTrash(section).catch(() => 0);
  const code = await getMyCentreCode();
  const sections = section ? [section] : ["students", "staff", "rooms", "schedule", "examSchedule"];
  const items = [];
  for (const sec of sections) {
    const snap = await get(ref(rtdb, `centers/${code}/trash/${sec}`)).catch(() => null);
    if (!snap?.exists()) continue;
    const val = snap.val() || {};
    for (const [trashKey, entry] of Object.entries(val)) {
      if (!entry || isTrashExpired(entry)) continue;
      items.push({
        trashKey,
        section: sec,
        batchId: entry.batchId || `${sec}_${entry.reason || "manual"}_${String(entry.deletedAt || "").slice(0, 10)}`,
        reason: entry.reason || "",
        id: entry.id || trashKey,
        data: entry.data || {},
        deletedAt: entry.deletedAt || "",
        expiresAt: entry.expiresAt || "",
        deletedBy: entry.deletedBy || ""
      });
    }
  }
  items.sort((a, b) => String(b.deletedAt).localeCompare(String(a.deletedAt)));
  return items;
}

export async function restoreTrashItem(section, trashKey) {
  const code = await getMyCentreCode();
  const snap = await get(ref(rtdb, `centers/${code}/trash/${section}/${trashKey}`)).catch(() => null);
  if (!snap?.exists()) throw new Error("Trash record not found / रिकॉर्ड नहीं मिला।");
  const entry = snap.val();
  const rawData = { ...(entry.data || {}) };
  const targetNode = rawData._sourceNode || section;
  delete rawData._sourceNode;
  const targetId = String(entry.id || trashKey).replace(/[.#$/\[\]]/g, "_");
  await set(ref(rtdb, `centers/${code}/${targetNode}/${targetId}`), rawData);
  await remove(ref(rtdb, `centers/${code}/trash/${section}/${trashKey}`));
  return targetId;
}

export async function restoreTrashBatch(section, batchId) {
  const code = await getMyCentreCode();
  const snap = await get(ref(rtdb, `centers/${code}/trash/${section}`)).catch(() => null);
  if (!snap?.exists()) return 0;
  const val = snap.val() || {};
  let restored = 0;
  for (const [trashKey, entry] of Object.entries(val)) {
    if (!entry || isTrashExpired(entry)) continue;
    const entryBatch = entry.batchId || `${section}_${entry.reason || "manual"}_${String(entry.deletedAt || "").slice(0, 10)}`;
    if (entryBatch !== batchId) continue;
    await restoreTrashItem(section, trashKey);
    restored++;
  }
  return restored;
}

export async function cleanupDuplicateStudentsToTrash() {
  const code = await getMyCentreCode();
  const snap = await get(ref(rtdb, `centers/${code}/students`)).catch(() => null);
  const all = snap?.exists() ? snap.val() || {} : {};
  const seen = new Map();
  const duplicates = {};

  const entries = Object.entries(all).filter(([, r]) => r && typeof r === "object");
  entries.sort((a, b) => {
    const ta = Date.parse(a[1]?.updatedAt || 0) || 0;
    const tb = Date.parse(b[1]?.updatedAt || 0) || 0;
    return tb - ta;
  });

  for (const [k, r] of entries) {
    const roll = String(r["Roll No"] ?? r.roll ?? "").trim();
    const qpid = normalizeQpid(r["Paper Code"] ?? r.code ?? r.paperCode ?? "");
    const typ = String(r.Type ?? r.type ?? "Regular").trim().toLowerCase();
    if (!roll || !qpid) continue;
    const dedupKey = `${roll}__${qpid}__${typ}`;
    if (!seen.has(dedupKey)) {
      seen.set(dedupKey, k);
    } else {
      duplicates[k] = r;
    }
  }

  const count = Object.keys(duplicates).length;
  if (!count) return 0;
  const batchId = `students_duplicate_entry_${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}`;
  return moveRecordsToTrash("students", duplicates, "duplicate_entry", batchId);
}

export async function deleteStaffToTrash(ids = []) {
  const code = await getMyCentreCode();
  const snap = await get(ref(rtdb, `centers/${code}/staff`)).catch(() => null);
  const all = snap?.exists() ? snap.val() || {} : {};
  const map = {};
  for (const id of ids) {
    if (all[id]) map[id] = all[id];
  }
  return moveRecordsToTrash("staff", map, "manual_delete");
}

export async function deleteScheduleToTrash(ids = []) {
  const code = await getMyCentreCode();
  const [sSnap, eSnap] = await Promise.all([
    get(ref(rtdb, `centers/${code}/schedule`)).catch(() => null),
    get(ref(rtdb, `centers/${code}/examSchedule`)).catch(() => null)
  ]);
  const sAll = sSnap?.exists() ? sSnap.val() || {} : {};
  const eAll = eSnap?.exists() ? eSnap.val() || {} : {};
  const sMap = {}, eMap = {};
  const idSet = new Set((ids || []).map((x) => String(x || "").trim()).filter(Boolean));

  for (const [k, v] of Object.entries(sAll)) {
    if (idSet.has(k)) sMap[k] = { ...(v || {}), _sourceNode: "schedule" };
  }
  for (const [k, v] of Object.entries(eAll)) {
    if (idSet.has(k)) eMap[k] = { ...(v || {}), _sourceNode: "examSchedule" };
  }

  const c1 = await moveRecordsToTrash("schedule", sMap, "manual_delete");
  const c2 = await moveRecordsToTrash("examSchedule", eMap, "manual_delete");
  return c1 + c2;
}

export async function deleteRoomsToTrash(roomIdsOrNames = []) {
  const code = await getMyCentreCode();
  const snap = await get(ref(rtdb, `centers/${code}/rooms`)).catch(() => null);
  const all = snap?.exists() ? snap.val() || {} : {};
  const targetSet = new Set((roomIdsOrNames || []).map((x) => String(x || "").trim().toLowerCase()));
  const map = {};
  for (const [k, v] of Object.entries(all)) {
    const rName = String(v?.roomName ?? v?.name ?? k).trim().toLowerCase();
    if (targetSet.has(k.toLowerCase()) || targetSet.has(rName)) {
      map[k] = v;
    }
  }
  return moveRecordsToTrash("rooms", map, "manual_delete");
}

export async function deleteStudentsByFilterToTrash({ keys = [], qpid = "", course = "", sem = "", examType = "", clearAll = false } = {}) {
  const code = await getMyCentreCode();
  const snap = await get(ref(rtdb, `centers/${code}/students`)).catch(() => null);
  const all = snap?.exists() ? snap.val() || {} : {};
  const keySet = new Set((keys || []).map((x) => String(x).trim()));
  const qNorm = normalizeQpid(qpid);
  const cNorm = String(course || "").trim().toLowerCase();
  const sNorm = String(sem || "").trim().toLowerCase();
  const tNorm = String(examType || "").trim().toLowerCase();

  const toMove = {};
  for (const [k, r] of Object.entries(all)) {
    if (!r || typeof r !== "object") continue;
    if (clearAll) {
      toMove[k] = r;
      continue;
    }
    if (keySet.size && keySet.has(k)) {
      toMove[k] = r;
      continue;
    }
    const rCode = normalizeQpid(r["Paper Code"] ?? r.code ?? r.paperCode ?? "");
    const rCourse = String(r.Course ?? r.course ?? "").trim().toLowerCase();
    const rSem = String(r.Semester ?? r.sem ?? "").trim().toLowerCase();
    const rType = String(r.Type ?? r.type ?? r["Exam Type Name"] ?? "").trim().toLowerCase();

    const hasFilter = Boolean(qNorm || cNorm || sNorm || tNorm);
    if (!hasFilter) continue;
    if (qNorm && rCode !== qNorm) continue;
    if (cNorm && !rCourse.includes(cNorm)) continue;
    if (sNorm && rSem !== sNorm) continue;
    if (tNorm && !rType.includes(tNorm)) continue;
    toMove[k] = r;
  }
  return moveRecordsToTrash("students", toMove, "filter_delete");
}

// --- STUDENTS UPLOAD & PAGINATION ---
export async function uploadCentreStatementRows(rows, username = "", forcedExamType = "") {
  const code = await getMyCentreCode();
  const user = String(username || getMyUsername() || "Pawan").trim();
  const snap = await get(ref(rtdb, `centers/${code}/students`)).catch(() => null);
  const existing = snap?.exists() ? snap.val() || {} : {};

  let added = 0;
  let filledBlanks = 0;
  let skipped = 0;

  for (const rawRow of rows || []) {
    if (!rawRow || typeof rawRow !== "object") continue;
    const rollNo = pickField(rawRow, ["roll_no", "Roll No", "Exam Roll No", "RollNumber", "roll"]);
    const studentName = pickField(rawRow, ["Student Name", "Name", "studentName"]);
    const course = pickField(rawRow, ["Course Name", "Course", "Programme Name", "course"]);
    const semester = pickField(rawRow, ["Semester", "Sem", "sem"]);
    const subjectName = pickField(rawRow, ["Subject Name", "Subject", "subject"]);
    const rawType = forcedExamType || pickField(rawRow, ["Exam Type Name", "Type", "Exam Type", "type"]) || "Regular";
    const type = /re[-\s]*appear/i.test(rawType) ? "Reappear" : "Regular";

    const qpidCandidates = [
      pickField(rawRow, ["QPID1", "Paper Code", "QPID List", "paperCode", "code"]),
      pickField(rawRow, ["QPID2"]),
      pickField(rawRow, ["QPID3"])
    ].filter((v) => v && !/^fa$/i.test(v));

    const codeTokens = [];
    for (const rc of qpidCandidates) {
      for (const tok of rc.split(/[\s,/_]+/)) {
        const clean = normalizeQpid(tok);
        if (clean && !/^fa$/i.test(clean) && !codeTokens.includes(clean)) codeTokens.push(clean);
      }
    }
    if (!rollNo || !codeTokens.length) { skipped++; continue; }

    for (const pCode of codeTokens) {
      let matchKey = "";
      let prev = null;
      const preferredKey = `${normUser(user)}_${rollNo}_${pCode}`.replace(/[^a-z0-9_-]/gi, "_");
      const typedKey = `${normUser(user)}_${rollNo}_${pCode}_${type.toLowerCase()}`.replace(/[^a-z0-9_-]/gi, "_");

      if (existing[typedKey]) {
        matchKey = typedKey;
        prev = existing[typedKey];
      } else if (existing[preferredKey]) {
        matchKey = preferredKey;
        prev = existing[preferredKey];
      } else {
        for (const [ek, ev] of Object.entries(existing)) {
          if (!ev || typeof ev !== "object") continue;
          const eRoll = String(ev["Roll No"] ?? ev.roll ?? "").trim();
          const eCode = normalizeQpid(ev["Paper Code"] ?? ev.code ?? ev.paperCode ?? "");
          if (eRoll === rollNo && eCode === pCode) {
            matchKey = ek;
            prev = ev;
            break;
          }
        }
      }

      if (!prev) {
        const entry = {
          Username: user,
          username: user,
          "Roll No": rollNo,
          roll: rollNo,
          "Student Name": studentName,
          name: studentName,
          Course: course,
          course,
          Semester: semester,
          sem: semester,
          "Paper Code": pCode,
          code: pCode,
          "Subject Name": subjectName,
          subject: subjectName,
          Type: type,
          type,
          updatedAt: new Date().toISOString()
        };
        await set(ref(rtdb, `centers/${code}/students/${typedKey}`), entry);
        existing[typedKey] = entry;
        added++;
      } else {
        const patch = {};
        if (course && String(prev.Course ?? prev.course ?? "").trim() !== course) patch.Course = patch.course = course;
        if (semester && String(prev.Semester ?? prev.sem ?? "").trim() !== semester) patch.Semester = patch.sem = semester;
        if (studentName && String(prev["Student Name"] ?? prev.name ?? "").trim() !== studentName) patch["Student Name"] = patch.name = studentName;
        if (subjectName && String(prev["Subject Name"] ?? prev.subject ?? "").trim() !== subjectName) patch["Subject Name"] = patch.subject = subjectName;
        if (type && String(prev.Type ?? prev.type ?? "").trim().toLowerCase() !== type.toLowerCase()) patch.Type = patch.type = type;
        if (Object.keys(patch).length) {
          patch.updatedAt = new Date().toISOString();
          await set(ref(rtdb, `centers/${code}/students/${matchKey}`), { ...prev, ...patch });
          existing[matchKey] = { ...prev, ...patch };
          filledBlanks++;
        } else {
          skipped++;
        }
      }
    }
  }

  return { added, filledBlanks, skipped, totalAfter: Object.keys(existing).length };
}

export async function syncMasterWorkbookData(payload, username = "") {
  const user = String(username || getMyUsername() || "Pawan").trim();
  const stRes = payload?.students?.length
    ? await uploadCentreStatementRows(payload.students, user)
    : { added: 0, filledBlanks: 0, skipped: 0 };

  let staffSaved = 0;
  for (const s of payload?.staff || []) {
    const name = pickField(s, ["Name", "name"]);
    if (!name) continue;
    await saveStaff({
      name,
      designation: pickField(s, ["Designation", "designation"]) || "Asstt.",
      beneficiaryId: pickField(s, ["Beneficiary ID", "Ben ID", "beneficiaryId"]),
      username: user
    });
    staffSaved++;
  }

  let roomsSaved = 0;
  for (let i = 0; i < (payload?.rooms || []).length; i++) {
    const r = payload.rooms[i];
    const rName = pickField(r, ["Room Name", "name", "room"]);
    if (!rName) continue;
    const cap = Number(pickField(r, ["Capacity", "capacity"]) || 28) || 28;
    await saveMasterRoom({ id: roomKeyFromName(rName), roomName: rName, capacity: cap, rows: [7, 7, 7, 7], username: user, order: i + 1 });
    roomsSaved++;
  }

  let scheduleSaved = 0;
  for (const sc of payload?.schedule || []) {
    const pCode = pickField(sc, ["Paper Code", "code", "paperCode"]);
    const dt = pickField(sc, ["Exam Date", "Date", "date"]);
    const sh = pickField(sc, ["Shift", "shift"]) || "Morning";
    if (!pCode || !dt) continue;
    await saveScheduleItem({ paperCode: pCode, date: dt, shift: sh, username: user });
    scheduleSaved++;
  }

  return {
    studentsAdded: stRes.added,
    studentsFilled: stRes.filledBlanks,
    studentsSkipped: stRes.skipped,
    staffSaved,
    roomsSaved,
    scheduleSaved
  };
}

export async function getStudentsPage({ page = 1, pageSize = "50", query = "" } = {}) {
  const code = await getMyCentreCode();
  const snap = await get(ref(rtdb, `centers/${code}/students`)).catch(() => null);
  const rawList = snap?.exists() ? Object.entries(snap.val() || {}).map(([k, v]) => ({ ...(v || {}), _key: k })) : [];

  const dedupMap = new Map();
  rawList
    .filter((r) => r && typeof r === "object")
    .forEach((r) => {
      const course = String(r.Course ?? r.course ?? "").trim();
      const paperCode = normalizeQpid(r["Paper Code"] ?? r.code ?? r.paperCode ?? "");
      const rollNo = String(r["Roll No"] ?? r.roll ?? "").trim();
      const semester = String(r.Semester ?? r.sem ?? "").trim();
      const studentName = String(r["Student Name"] ?? r.name ?? "").trim();
      const subjectName = String(r["Subject Name"] ?? r.subject ?? "").trim();
      const type = String(r.Type ?? r.type ?? "Regular").trim();
      if (!rollNo || !paperCode) return;

      const rowObj = {
        recordKey: r._key || "",
        course,
        paperCode,
        rollNo,
        semester,
        studentName,
        subjectName,
        type,
        _updatedAt: Date.parse(r.updatedAt || 0) || 0
      };
      const k = `${rollNo}__${paperCode}__${type.toLowerCase()}`;
      const prev = dedupMap.get(k);
      if (!prev || rowObj._updatedAt >= prev._updatedAt) {
        dedupMap.set(k, rowObj);
      }
    });
  const allRows = Array.from(dedupMap.values());

  const q = String(query || "").trim().toLowerCase();
  const filtered = q
    ? allRows.filter((r) =>
        [r.course, r.paperCode, r.rollNo, r.semester, r.studentName, r.subjectName, r.type]
          .some((v) => String(v || "").toLowerCase().includes(q))
      )
    : allRows;

  const totalAll = allRows.length;
  const totalFiltered = filtered.length;
  const isAll = String(pageSize).toUpperCase() === "ALL";
  const limit = isAll ? Math.max(totalFiltered, 1) : Math.max(1, Number(pageSize) || 50);
  const totalPages = Math.max(1, Math.ceil(totalFiltered / limit));
  const safePage = Math.min(Math.max(1, Number(page) || 1), totalPages);
  const start = (safePage - 1) * limit;
  const rows = filtered.slice(start, start + limit);

  return {
    rows,
    page: safePage,
    totalPages,
    totalAll,
    totalFiltered,
    startIndex: totalFiltered ? start + 1 : 0,
    endIndex: start + rows.length
  };
}
