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

export function normalizeDateISO(raw) {
  if (raw === null || raw === undefined || raw === "") return "";
  if (typeof raw === "number" && raw > 20000 && raw < 100000) {
    const dt = new Date(Math.round((raw - 25569) * 86400 * 1000));
    return dt.toISOString().slice(0, 10);
  }
  const s = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.slice(0, 10).match(/^(\d{2})[-\/](\d{2})[-\/](\d{4})$/);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  const parsed = new Date(s);
  if (!Number.isNaN(parsed.getTime())) return parsed.toISOString().slice(0, 10);
  return s.slice(0, 10);
}

export function normCode(val) {
  return String(val ?? "").replace(/\.0$/, "").replace(/[^0-9A-Za-z_-]/g, "").trim();
}

export function seatPairKey(roll, code) {
  return `${String(roll ?? "").trim()}_${normCode(code)}`;
}

function mapFlatSeatingRow(row = {}) {
  const roll = String(row.RollNumber ?? row["Roll No"] ?? row.roll ?? "").trim();
  const code = normCode(row.PaperCode ?? row["Paper Code"] ?? row.code ?? "");
  const room = String(row.RoomNo ?? row["Room No"] ?? row.room ?? "").trim();
  const rowNo = Number(row.RowNo ?? row["Row No"] ?? row.row) || 1;
  const benchNo = Number(row.BenchNo ?? row["Bench No"] ?? row.bench) || 1;
  if (!roll || !room) return null;
  return {
    roll,
    code,
    course: String(row.Course ?? row.course ?? "").trim(),
    sem: String(row.Semester ?? row.sem ?? "").trim(),
    subject: String(row["Subject Name"] ?? row.subject ?? "").trim(),
    room,
    row: rowNo,
    bench: benchNo
  };
}

export async function loadExamDayStudents(date, shift) {
  const isoDate = normalizeDateISO(date);
  const shiftNorm = normShift(shift);
  if (!isoDate) return { strength: {}, students: [] };

  const [schedRaw, studentsRaw] = await Promise.all([
    readCenterSection("examSchedule"),
    readCenterSection("students")
  ]);

  const activeCodes = [];
  const codeMeta = {};

  toList(schedRaw || {}).forEach((row) => {
    const rDate = normalizeDateISO(row["Exam Date"] ?? row.Date ?? row.date ?? "");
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
  const isoDate = normalizeDateISO(date);
  const rooms = await getEffectiveRoomsForShift(isoDate, shift);
  return rooms.map((r) => ({
    name: r.roomName,
    capacity: r.capacity || r.rows.reduce((a, b) => a + b, 0),
    rows: Array.isArray(r.rows) && r.rows.length ? r.rows : [7, 7, 7, 7],
    isOverride: Boolean(r.isOverride)
  }));
}

export function subscribeSeatingFrame(date, shift, callback) {
  const isoDate = normalizeDateISO(date);
  const shiftNorm = normShift(shift);
  const key = frameKey(isoDate, shiftNorm);

  let frameData = null;
  let rootData = null;

  const emit = () => {
    let records = [];
    let roomCopiesMap = {};
    let updatedAt = "";

    if (frameData) {
      records = Array.isArray(frameData.records)
        ? frameData.records
        : Object.values(frameData.records || {});
      roomCopiesMap = frameData.roomCopiesMap || {};
      updatedAt = frameData.updatedAt || "";
    }

    if (!records.length && rootData && typeof rootData === "object") {
      const flat = [];
      Object.values(rootData).forEach((entry) => {
        if (!entry || typeof entry !== "object") return;
        if (Array.isArray(entry.records)) return;
        const rDate = normalizeDateISO(entry.Date ?? entry.date ?? "");
        const rShift = normShift(entry.Shift ?? entry.shift ?? "Morning");
        if (rDate === isoDate && rShift === shiftNorm) {
          const mapped = mapFlatSeatingRow(entry);
          if (mapped) flat.push(mapped);
        }
      });
      if (flat.length) records = flat;
    }

    callback({ records, roomCopiesMap, updatedAt });
  };

  const unsubFrame = subscribeCenterSection(`seatingPlans/${key}`, (data) => {
    frameData = data || null;
    emit();
  });

  const unsubRoot = subscribeCenterSection("seatingPlans", (data) => {
    rootData = data || null;
    emit();
  });

  return () => {
    unsubFrame?.();
    unsubRoot?.();
  };
}

export async function saveSeatingFrame(date, shift, records, roomCopiesMap = {}, username = "") {
  const centreCode = await getMyCentreCode();
  const isoDate = normalizeDateISO(date);
  const shiftNorm = normShift(shift);
  const key = frameKey(isoDate, shiftNorm);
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
    date: isoDate,
    shift: shiftNorm,
    records: cleanRecords,
    roomCopiesMap: roomCopiesMap || {},
    updatedAt: new Date().toISOString()
  });
}

export async function clearSeatingFrame(date, shift) {
  const centreCode = await getMyCentreCode();
  const isoDate = normalizeDateISO(date);
  await remove(ref(rtdb, `centers/${centreCode}/seatingPlans/${frameKey(isoDate, shift)}`));
}
