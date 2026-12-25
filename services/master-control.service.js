import { rtdb } from "../config/firebase-config.js";
import { ref, remove, set, update } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import {
  getMyCentreCode,
  readCenterSection,
  saveCenterRecord,
  subscribeCenterSection
} from "./center-db.service.js";
import { saveMasterRoom } from "./rooms.service.js";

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

export function normalizeQpid(raw) {
  if (raw === null || raw === undefined) return "";
  let s = String(raw)
    .replace(/\.0$/, "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "")
    .replace(/\s*-\s*/g, "-")
    .replace(/[^A-Z0-9-]/g, "");
  if (!s) return "";
  const m = s.match(/^(\d{4,7})(?:-([A-Z0-9]+)|([A-Z]+))?$/);
  if (m) {
    const suffix = m[2] ? `-${m[2]}` : m[3] ? m[3] : "";
    return `${m[1]}${suffix}`;
  }
  return s;
}

export function splitQpidList(raw) {
  if (raw === null || raw === undefined) return [];
  return [...new Set(String(raw).split(/[\s,/;]+/).map((x) => normalizeQpid(x)).filter(Boolean))];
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
    cb(
      list.sort((a, b) =>
        String(a["Exam Date"] ?? a.Date ?? a.date ?? "").localeCompare(
          String(b["Exam Date"] ?? b.Date ?? b.date ?? "")
        )
      )
    )
  );
}

export async function saveScheduleItem({ id = "", date, shift, paperCode, subject = "", className = "", username = "" }) {
  const cleanDate = String(date || "").trim();
  const cleanCode = normalizeQpid(paperCode);
  if (!cleanDate || !cleanCode) throw new Error("Date aur QPID / Paper Code zaroori hain");
  const key = id || `sch_${cleanDate}_${cleanCode}`;
  await saveCenterRecord("examSchedule", key, {
    Username: username,
    Date: cleanDate,
    "Exam Date": cleanDate,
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

/* LOCKS */
export function subscribeFrameLocks(date, shift, cb) {
  return subscribeCenterSection(`locks/${frameKey(date, shift)}`, (data) =>
    cb({ seating: false, memo: false, duty: false, attendance: false, billing: false, ...(data || {}) })
  );
}

export async function saveFrameModuleLock(date, shift, moduleKey, locked, username = "") {
  await saveCenterRecord(`locks/${frameKey(date, shift)}`, moduleKey, {
    locked: Boolean(locked),
    updatedBy: username,
    updatedAt: new Date().toISOString()
  });
}

export function subscribeFrameCodeLocks(date, shift, cb) {
  return subscribeCenterSection(`codeLocks/${frameKey(date, shift)}`, (data) => cb(data || {}));
}

export async function saveFrameCodeLock(date, shift, paperCode, locked, username = "") {
  const code = normalizeQpid(paperCode);
  if (!code) throw new Error("QPID / Paper Code required");
  await saveCenterRecord(`codeLocks/${frameKey(date, shift)}`, code, {
    locked: Boolean(locked),
    updatedBy: username,
    updatedAt: new Date().toISOString()
  });
}

/* CENTRE STATEMENT UPLOAD: SKIP EXISTING, FILL BLANK FIELDS ONLY, ADD NEW */
export async function uploadCentreStatementRows(rows = [], username = "") {
  const centreCode = await getMyCentreCode();
  const existingRaw = await readCenterSection("students");
  const existingByKey = new Map();

  Object.entries(existingRaw || {}).forEach(([id, r]) => {
    const roll = String(r?.["Roll No"] ?? r?.rollNo ?? r?.roll ?? "").trim();
    const code = normalizeQpid(r?.["Paper Code"] ?? r?.paperCode ?? r?.code ?? "");
    if (roll && code) existingByKey.set(`${roll}__${code}`, { id, data: r });
  });

  let added = 0;
  let filledBlanks = 0;
  let skipped = 0;
  const batchKeys = new Set();

  const FIELDS = ["Student Name", "Course", "Semester", "Paper Code", "Subject Name", "Type"];

  for (const row of rows || []) {
    const clean = {};
    Object.entries(row || {}).forEach(([k, v]) => {
      clean[String(k).toLowerCase().replace(/[^a-z0-9]/g, "")] = v;
    });

    const roll = String(clean.examrollno ?? clean.rollno ?? clean.roll ?? "").trim();
    const incoming = {
      "Student Name": String(clean.studentname ?? clean.name ?? "").trim(),
      Course: String(clean.programmename ?? clean.coursename ?? clean.course ?? "").trim(),
      Semester: String(clean.sem ?? clean.semester ?? "").trim(),
      "Subject Name": String(clean.subjectname ?? clean.subject ?? "").trim(),
      Type: String(clean.examtype ?? clean.type ?? "").trim()
    };
    const codes = splitQpidList(clean.qpidlist ?? clean.qpid1 ?? clean.qpid ?? clean.papercode ?? clean.code ?? "");
    if (!roll || !codes.length) continue;

    for (const code of codes) {
      const dedupKey = `${roll}__${code}`;
      const existing = existingByKey.get(dedupKey);

      if (existing) {
        const patch = {};
        FIELDS.forEach((f) => {
          if (f === "Paper Code") return;
          const curVal = String(existing.data?.[f] ?? "").trim();
          const newVal = String(incoming[f] ?? "").trim();
          if (!curVal && newVal) patch[f] = newVal;
        });
        if (Object.keys(patch).length > 0) {
          await update(ref(rtdb, `centers/${centreCode}/students/${existing.id}`), patch);
          existing.data = { ...existing.data, ...patch };
          filledBlanks++;
        } else {
          skipped++;
        }
        continue;
      }

      if (batchKeys.has(dedupKey)) { skipped++; continue; }
      batchKeys.add(dedupKey);

      const safeKey = `st_${roll}_${code}`.replace(/[^A-Za-z0-9_-]/g, "_");
      const record = {
        Username: username,
        "Roll No": roll,
        "Student Name": incoming["Student Name"],
        Course: incoming.Course,
        Semester: incoming.Semester,
        "Paper Code": code,
        "Subject Name": incoming["Subject Name"],
        Type: incoming.Type
      };
      await set(ref(rtdb, `centers/${centreCode}/students/${safeKey}`), record);
      existingByKey.set(dedupKey, { id: safeKey, data: record });
      added++;
    }
  }

  return { added, filledBlanks, skipped, totalAfter: existingByKey.size };
}

export async function syncMasterWorkbookData({ students = [], staff = [], rooms = [], schedule = [] }, username = "") {
  const result = {
    studentsAdded: 0,
    studentsFilled: 0,
    studentsSkipped: 0,
    staffSaved: 0,
    roomsSaved: 0,
    scheduleSaved: 0
  };

  if (students.length) {
    const stRes = await uploadCentreStatementRows(students, username);
    result.studentsAdded = stRes.added;
    result.studentsFilled = stRes.filledBlanks;
    result.studentsSkipped = stRes.skipped;
  }

  for (const s of staff) {
    const name = String(s.Name ?? s.name ?? "").trim();
    if (!name) continue;
    await saveStaff({
      name,
      designation: String(s.Designation ?? s.designation ?? "").trim(),
      beneficiaryId: String(s["Beneficiary ID"] ?? s["Ben ID"] ?? s.beneficiaryId ?? "").trim(),
      username
    });
    result.staffSaved++;
  }

  for (const r of rooms) {
    const roomName = String(r["Room Name"] ?? r.name ?? "").trim();
    if (!roomName) continue;
    const rows = Array.isArray(r.rows) ? r.rows : [7, 7, 7, 7];
    const cap = Number(r.Capacity ?? r.capacity) || rows.reduce((a, b) => a + b, 0);
    await saveMasterRoom({ roomName, capacity: cap, rows, username });
    result.roomsSaved++;
  }

  for (const sc of schedule) {
    const code = normalizeQpid(sc["Paper Code"] ?? sc.code ?? "");
    const date = String(sc["Exam Date"] ?? sc.date ?? "").slice(0, 10);
    const shift = normShift(sc.Shift ?? sc.shift ?? "Morning");
    if (!code || !date) continue;
    await saveScheduleItem({ paperCode: code, date, shift, username });
    result.scheduleSaved++;
  }

  return result;
}

export async function getStudentsPage({ page = 1, pageSize = 50, query = "" } = {}) {
  const raw = await readCenterSection("students");
  let list = toList(raw || {}).map((r) => ({
    course: String(r.Course ?? r.course ?? ""),
    paperCode: normalizeQpid(r["Paper Code"] ?? r.paperCode ?? r.code ?? ""),
    rollNo: String(r["Roll No"] ?? r.rollNo ?? r.roll ?? ""),
    semester: String(r.Semester ?? r.semester ?? r.sem ?? ""),
    studentName: String(r["Student Name"] ?? r.studentName ?? r.name ?? ""),
    subjectName: String(r["Subject Name"] ?? r.subjectName ?? r.subject ?? ""),
    type: String(r.Type ?? r.type ?? "")
  }));

  const q = String(query || "").trim().toLowerCase();
  if (q) {
    list = list.filter(
      (s) =>
        s.rollNo.toLowerCase().includes(q) ||
        s.paperCode.toLowerCase().includes(q) ||
        s.studentName.toLowerCase().includes(q) ||
        s.subjectName.toLowerCase().includes(q) ||
        s.course.toLowerCase().includes(q) ||
        s.type.toLowerCase().includes(q)
    );
  }

  const totalFiltered = list.length;
  const size = pageSize === "ALL" ? Math.max(totalFiltered, 1) : Math.max(1, Number(pageSize) || 50);
  const totalPages = Math.max(1, Math.ceil(totalFiltered / size));
  const safePage = Math.min(Math.max(1, Number(page) || 1), totalPages);
  const start = (safePage - 1) * size;
  const rows = pageSize === "ALL" ? list : list.slice(start, start + size);

  return {
    totalAll: Object.keys(raw || {}).length,
    totalFiltered,
    page: safePage,
    pageSize: pageSize === "ALL" ? "ALL" : size,
    totalPages,
    startIndex: totalFiltered ? start + 1 : 0,
    endIndex: totalFiltered ? Math.min(start + rows.length, totalFiltered) : 0,
    rows
  };
}
