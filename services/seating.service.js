import { ref, get, set } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { rtdb } from "../config/firebase-config.js";
import {
  getMyCentreCode,
  getMyUsername,
  normDateISO,
  normShift,
  cleanCode,
  makeFrameKey,
  normUser
} from "./center-db.service.js";
import { loadEffectiveRoomsForFrame } from "./rooms.service.js";

export { normDateISO as normalizeDateISO };

function sanitizeDbKey(key) {
  return String(key ?? "")
    .trim()
    .replace(/[.#$/[\]]/g, "_")
    .replace(/\s+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "") || "room";
}

function userMatches(rowUser, targetUser) {
  const r = normUser(rowUser);
  const t = normUser(targetUser);
  if (!t || !r || r === "undefined") return true;
  return r === t;
}

function parseStudentLookup(rawStudents, targetUser) {
  const byRollCode = new Map();
  const byCode = new Map();
  const list = [];

  const entries = Array.isArray(rawStudents)
    ? rawStudents
    : rawStudents && typeof rawStudents === "object"
      ? Object.values(rawStudents)
      : [];

  entries.forEach((st) => {
    if (!st || typeof st !== "object") return;
    const sUser = st.username ?? st.Username ?? "";
    if (!userMatches(sUser, targetUser)) return;

    const roll = String(st.roll ?? st["Roll No"] ?? st.RollNo ?? st.rollNo ?? "").trim();
    const code = cleanCode(st.code ?? st.paperCode ?? st["Paper Code"] ?? st.paper_code ?? "");
    const name = String(st.name ?? st.studentName ?? st["Student Name"] ?? "").trim();
    const course = String(st.course ?? st.Course ?? "").trim();
    const sem = String(st.sem ?? st.semester ?? st.Semester ?? "").trim().replace(/^sem[-\s]*/i, "");
    const subject = String(st.subject ?? st.subjectName ?? st["Subject Name"] ?? "").trim();
    const type = String(st.type ?? st.Type ?? "Regular").trim();

    if (!roll || !code) return;
    const meta = { roll, name, course, sem, code, subject, type };
    byRollCode.set(`${roll}_${code}`, meta);
    if (!byCode.has(code)) byCode.set(code, meta);
    list.push(meta);
  });

  return { byRollCode, byCode, list };
}

export async function loadExamDayStudents(dateStr, shiftStr, usernameFilter = "") {
  const targetDate = normDateISO(dateStr);
  const targetShift = normShift(shiftStr);
  const targetUser = usernameFilter || getMyUsername();
  const code = await getMyCentreCode();

  const [schedSnap, legacySchedSnap, studSnap] = await Promise.all([
    get(ref(rtdb, `centers/${code}/schedule`)).catch(() => null),
    get(ref(rtdb, `centers/${code}/examSchedule`)).catch(() => null),
    get(ref(rtdb, `centers/${code}/students`)).catch(() => null)
  ]);

  const schedEntries = [];
  if (legacySchedSnap?.exists()) {
    const v = legacySchedSnap.val();
    schedEntries.push(...(Array.isArray(v) ? v : Object.values(v || {})));
  }
  if (schedSnap?.exists()) {
    const v = schedSnap.val();
    schedEntries.push(...(Array.isArray(v) ? v : Object.values(v || {})));
  }

  const activeCodes = new Set();
  schedEntries.forEach((item) => {
    if (!item || typeof item !== "object") return;
    const rUser = item.username ?? item.Username ?? "";
    const sDate = normDateISO(item.date ?? item.Date ?? item["Exam Date"] ?? item.examDate ?? "");
    const sShift = normShift(item.shift ?? item.Shift ?? "Morning");
    const pCode = cleanCode(item.code ?? item.paperCode ?? item["Paper Code"] ?? "");

    if (userMatches(rUser, targetUser) && sDate === targetDate && sShift === targetShift && pCode) {
      activeCodes.add(pCode);
    }
  });

  const rawStud = studSnap?.exists() ? studSnap.val() : {};
  const { byRollCode, byCode, list } = parseStudentLookup(rawStud, targetUser);

  if (activeCodes.size === 0) {
    return { strength: {}, students: [], byRollCode, byCode };
  }

  const strength = {};
  activeCodes.forEach((c) => { strength[c] = 0; });

  const students = [];
  const seen = new Set();
  list.forEach((st) => {
    if (!activeCodes.has(st.code)) return;
    const key = `${st.roll}_${st.code}`;
    if (seen.has(key)) return;
    seen.add(key);
    strength[st.code] = (strength[st.code] || 0) + 1;
    students.push(st);
  });

  students.sort((a, b) => a.code.localeCompare(b.code) || a.roll.localeCompare(b.roll));
  return { strength, students, byRollCode, byCode };
}

export function normalizeSeatingRecord(rec, lookup = null) {
  if (!rec || typeof rec !== "object") return null;
  const roll = String(rec.roll ?? rec.RollNumber ?? rec.rollNo ?? "").trim();
  const code = cleanCode(rec.code ?? rec.PaperCode ?? rec.paperCode ?? "");
  const room = String(rec.room ?? rec.RoomNo ?? rec.roomName ?? "").trim();
  if (!roll || !room) return null;

  const meta =
    lookup?.byRollCode?.get(`${roll}_${code}`) ||
    lookup?.byCode?.get(code) ||
    {};

  return {
    roll,
    code,
    room,
    row: String(rec.row ?? rec.RowNo ?? 1).trim(),
    bench: String(rec.bench ?? rec.BenchNo ?? 1).trim(),
    course: String(rec.course ?? rec.Course ?? meta.course ?? "").trim(),
    sem: String(rec.sem ?? rec.semester ?? rec.Semester ?? meta.sem ?? "").trim().replace(/^sem[-\s]*/i, ""),
    subject: String(rec.subject ?? rec.Subject ?? meta.subject ?? "").trim()
  };
}

export async function loadSavedSeatingState(dateStr, shiftStr, usernameFilter = "", lookup = null) {
  const targetDate = normDateISO(dateStr);
  const targetShift = normShift(shiftStr);
  const targetUser = usernameFilter || getMyUsername();
  const fk = makeFrameKey(targetDate, targetShift);
  const code = await getMyCentreCode();

  const [allPlansSnap, legacySnap1, legacySnap2] = await Promise.all([
    get(ref(rtdb, `centers/${code}/seatingPlans`)).catch(() => null),
    get(ref(rtdb, `centers/${code}/Seating_State_Store`)).catch(() => null),
    get(ref(rtdb, `centers/${code}/seating_state_store`)).catch(() => null)
  ]);

  let roomCopiesMap = {};
  const records = [];
  const seen = new Set();
  let source = "None";

  const addRecord = (norm) => {
    if (!norm) return;
    const key = `${norm.room}_${norm.row}_${norm.bench}_${norm.roll}`;
    if (seen.has(key)) return;
    seen.add(key);
    records.push(norm);
  };

  if (allPlansSnap?.exists()) {
    const allPlans = allPlansSnap.val() || {};
    const fkLower = fk.toLowerCase();
    const matchedEntry = Object.entries(allPlans).find(([k]) => k.toLowerCase() === fkLower)?.[1];

    if (matchedEntry && typeof matchedEntry === "object" && matchedEntry.records) {
      if (matchedEntry.roomCopiesMap && typeof matchedEntry.roomCopiesMap === "object") {
        roomCopiesMap = { ...matchedEntry.roomCopiesMap };
      }
      const rawRecs = Array.isArray(matchedEntry.records)
        ? matchedEntry.records
        : Object.values(matchedEntry.records || {});
      rawRecs.forEach((r) => addRecord(normalizeSeatingRecord(r, lookup)));
      if (records.length) source = "seatingPlans";
    }

    if (records.length === 0) {
      const allFlat = [];
      const userFlat = [];
      Object.values(allPlans).forEach((node) => {
        if (!node || typeof node !== "object") return;
        const hasSeat = (node.RollNumber ?? node.roll) !== undefined && (node.RoomNo ?? node.room) !== undefined;
        if (!hasSeat) return;
        const rDate = normDateISO(node.Date ?? node.date ?? "");
        const rShift = normShift(node.Shift ?? node.shift ?? "Morning");
        if (rDate === targetDate && rShift === targetShift) {
          const norm = normalizeSeatingRecord(node, lookup);
          if (norm) {
            allFlat.push(norm);
            if (userMatches(node.Username ?? node.username ?? "", targetUser)) userFlat.push(norm);
          }
        }
      });
      const chosen = userFlat.length ? userFlat : allFlat;
      chosen.forEach(addRecord);
      if (records.length) source = "seatingPlans";
    }
  }

  if (records.length === 0) {
    const legacyRaw = legacySnap1?.exists() ? legacySnap1.val() : (legacySnap2?.exists() ? legacySnap2.val() : null);
    const allRows = [];
    const userRows = [];

    const walk = (node) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) return node.forEach(walk);
      const hasSeat = (node.RollNumber ?? node.roll) !== undefined && (node.RoomNo ?? node.room) !== undefined;
      if (hasSeat) {
        const rDate = normDateISO(node.Date ?? node.date ?? "");
        const rShift = normShift(node.Shift ?? node.shift ?? "Morning");
        if (rDate === targetDate && rShift === targetShift) {
          const norm = normalizeSeatingRecord(node, lookup);
          if (norm) {
            allRows.push(norm);
            if (userMatches(node.Username ?? node.username ?? "", targetUser)) userRows.push(norm);
          }
        }
        return;
      }
      Object.values(node).forEach(walk);
    };

    walk(legacyRaw);
    const chosen = userRows.length ? userRows : allRows;
    chosen.forEach(addRecord);
    if (records.length) source = "Seating_State_Store";
  }

  return { records, roomCopiesMap, source };
}

export async function saveSeatingPlanToRTDB({ date, shift, username, records, roomCopiesMap }) {
  const targetDate = normDateISO(date);
  const targetShift = normShift(shift);
  const user = String(username || getMyUsername() || "Pawan").trim();
  const fk = makeFrameKey(targetDate, targetShift);
  const code = await getMyCentreCode();

  const cleanRecords = (records || [])
    .map((r) => normalizeSeatingRecord(r))
    .filter(Boolean);

  const safeRoomCopiesMap = {};
  Object.entries(roomCopiesMap || {}).forEach(([roomKey, copies]) => {
    const cleanKey = sanitizeDbKey(roomKey);
    if (cleanKey) safeRoomCopiesMap[cleanKey] = Number(copies) || 1;
  });

  await set(ref(rtdb, `centers/${code}/seatingPlans/${fk}`), {
    date: targetDate,
    shift: targetShift,
    username: user,
    records: cleanRecords,
    roomCopiesMap: safeRoomCopiesMap,
    updatedAt: new Date().toISOString()
  });

  const legacyRows = {};
  cleanRecords.forEach((r, idx) => {
    const key = `${targetDate}_${targetShift.toLowerCase()}_${idx}`;
    legacyRows[key] = {
      Username: user,
      Date: targetDate,
      Shift: targetShift.toLowerCase(),
      RollNumber: r.roll,
      PaperCode: r.code,
      RoomNo: r.room,
      RowNo: r.row,
      BenchNo: r.bench
    };
  });
  await set(ref(rtdb, `centers/${code}/Seating_State_Store/${fk}`), legacyRows);

  return { count: cleanRecords.length };
}

export async function getEffectiveRooms(dateStr, shiftStr, usernameFilter = "") {
  return loadEffectiveRoomsForFrame(dateStr, shiftStr, usernameFilter);
}
