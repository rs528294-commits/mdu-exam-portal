import { rtdb } from "../config/firebase-config.js";
import { ref, remove, set } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import {
  getMyCentreCode,
  readCenterSection,
  subscribeCenterSection
} from "./center-db.service.js";
import { getEffectiveRoomsForShift } from "./rooms.service.js";
import { frameKey, normShift } from "./master-control.service.js";

function toList(obj = {}) {
  return Object.entries(obj || {}).map(([id, data]) => ({
    id,
    ...(typeof data === "object" && data !== null ? data : { value: data })
  }));
}

export function normCode(val) {
  return String(val ?? "").replace(/\.0$/, "").replace(/[^0-9A-Za-z_-]/g, "").trim();
}

export function seatPairKey(roll, code) {
  return `${String(roll ?? "").trim()}_${normCode(code)}`;
}

export async function loadExamDayStudents(date, shift) {
  const isoDate = String(date || "").slice(0, 10);
  const shiftNorm = normShift(shift);
  if (!isoDate) return { strength: {}, students: [] };

  const [schedRaw, studentsRaw] = await Promise.all([
    readCenterSection("examSchedule"),
    readCenterSection("students")
  ]);

  const activeCodes = [];
  const codeMeta = {};

  toList(schedRaw || {}).forEach((row) => {
    const rDate = String(row.Date ?? row.date ?? "").slice(0, 10);
    const rShift = normShift(row.Shift ?? row.shift ?? "Morning");
    const code = normCode(row["Paper Code"] ?? row.paperCode ?? row.code ?? "");
    if (rDate === isoDate && rShift === shiftNorm && code) {
      if (!activeCodes.includes(code)) activeCodes.push(code);
      codeMeta[code] = {
        course: String(row.Class ?? row.className ?? row.course ?? "").trim(),
        subject: String(row.Subject ?? row.subject ?? "").trim()
      };
    }
  });

  if (activeCodes.length === 0) return { strength: {}, students: [] };

  const strength = {};
  activeCodes.forEach((c) => { strength[c] = 0; });

  const studentLookup = {};
  const activeStudents = [];

  toList(studentsRaw || {}).forEach((row) => {
    const roll = String(row["Roll No"] ?? row.rollNo ?? row.roll ?? "").trim();
    const code = normCode(row["Paper Code"] ?? row.paperCode ?? row.code ?? "");
    if (!roll || !activeCodes.includes(code)) return;

    const course = String(row.Course ?? row.course ?? codeMeta[code]?.course ?? "").trim();
    const sem = String(row.Semester ?? row.semester ?? row.sem ?? "").trim();
    const subject = String(row["Subject Name"] ?? row.subjectName ?? row.subject ?? codeMeta[code]?.subject ?? "").trim();
    const name = String(row["Student Name"] ?? row.studentName ?? row.name ?? "").trim();

    strength[code] = (strength[code] || 0) + 1;
    studentLookup[`${roll}_${code}`] = { course, sem, subject };
    activeStudents.push({ roll, name, course, sem, code, subject });
  });

  activeStudents.sort((a, b) => a.code.localeCompare(b.code) || a.roll.localeCompare(b.roll));
  return { strength, students: activeStudents, studentLookup };
}

export async function loadEffectiveRoomsForFrame(date, shift) {
  const rooms = await getEffectiveRoomsForShift(date, shift);
  return rooms.map((r) => ({
    name: r.roomName,
    capacity: r.capacity || r.rows.reduce((a, b) => a + b, 0),
    rows: Array.isArray(r.rows) && r.rows.length ? r.rows : [7, 7, 7, 7],
    isOverride: Boolean(r.isOverride)
  }));
}

export function subscribeSeatingFrame(date, shift, callback) {
  return subscribeCenterSection(`seatingPlans/${frameKey(date, shift)}`, (data) => {
    const records = Array.isArray(data?.records)
      ? data.records
      : data && typeof data === "object"
      ? Object.values(data.records || {})
      : [];
    callback({
      records,
      roomCopiesMap: data?.roomCopiesMap || {},
      updatedAt: data?.updatedAt || ""
    });
  });
}

export async function saveSeatingFrame(date, shift, records, roomCopiesMap = {}, username = "") {
  const centreCode = await getMyCentreCode();
  const key = frameKey(date, shift);
  const seen = new Set();
  const cleanRecords = [];

  (records || []).forEach((rec) => {
    const roll = String(rec.roll ?? "").trim();
    const code = normCode(rec.code ?? "");
    const room = String(rec.room ?? "").trim();
    const row = Number(rec.row) || 1;
    const bench = Number(rec.bench) || 1;
    const uniq = `${room}_${row}_${bench}_${roll}`;
    if (roll && !seen.has(uniq)) {
      seen.add(uniq);
      cleanRecords.push({
        roll,
        code,
        course: String(rec.course ?? "").trim(),
        sem: String(rec.sem ?? "").trim(),
        subject: String(rec.subject ?? "").trim(),
        room,
        row,
        bench
      });
    }
  });

  await set(ref(rtdb, `centers/${centreCode}/seatingPlans/${key}`), {
    username,
    date: String(date || "").slice(0, 10),
    shift: normShift(shift),
    records: cleanRecords,
    roomCopiesMap: roomCopiesMap || {},
    updatedAt: new Date().toISOString()
  });
}

export async function clearSeatingFrame(date, shift) {
  const centreCode = await getMyCentreCode();
  await remove(ref(rtdb, `centers/${centreCode}/seatingPlans/${frameKey(date, shift)}`));
}
