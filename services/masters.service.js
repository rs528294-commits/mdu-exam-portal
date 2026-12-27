import { rtdb } from "../config/firebase-config.js";
import { ref, get } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { getMyCentreCode, normUser } from "./center-db.service.js";

function toEntries(val) {
  if (!val || typeof val !== "object") return [];
  if (Array.isArray(val)) {
    return val
      .map((item, idx) => (item ? { _key: String(idx), ...item } : null))
      .filter(Boolean);
  }
  return Object.entries(val)
    .filter(([, item]) => item && typeof item === "object")
    .map(([key, item]) => ({ _key: key, ...item }));
}

function normalizeDate(raw) {
  if (raw === null || raw === undefined || raw === "") return "";
  const s = String(raw).trim();
  const match = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (match) return match[1];
  const dmy = s.match(/^(\d{2})[-\/](\d{2})[-\/](\d{4})$/);
  return dmy ? `${dmy[3]}-${dmy[2]}-${dmy[1]}` : s;
}

function normalizeShift(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "morning" || s === "m") return "Morning";
  if (s === "evening" || s === "e") return "Evening";
  return String(raw || "").trim() || "Morning";
}

function shiftRank(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "morning" || s === "m" || s.startsWith("morn")) return 0;
  if (s === "evening" || s === "e" || s.startsWith("eve")) return 1;
  return 2;
}

function normalizePaperCode(raw) {
  if (raw === null || raw === undefined) return "";
  return String(raw).trim().replace(/\.0$/, "");
}

async function resolveCentreCode(usernameFallback = "") {
  try {
    const code = await getMyCentreCode();
    if (code) return String(code).trim();
  } catch (_) {}

  const u = normUser(usernameFallback);
  if (u === "pawan") return "819";
  if (u === "gckharkhoda") return "929";
  return "";
}

export async function loadExamSchedule(usernameFallback = "") {
  const centreCode = await resolveCentreCode(usernameFallback);
  if (!centreCode) return [];

  const base = `centers/${centreCode}`;
  const [schedSnap, legacySnap] = await Promise.all([
    get(ref(rtdb, `${base}/schedule`)).catch(() => null),
    get(ref(rtdb, `${base}/examSchedule`)).catch(() => null)
  ]);

  const merged = [
    ...toEntries(legacySnap?.exists() ? legacySnap.val() : null),
    ...toEntries(schedSnap?.exists() ? schedSnap.val() : null)
  ];

  const byKey = new Map();
  for (const row of merged) {
    const paperCode = normalizePaperCode(row["Paper Code"] ?? row.paperCode ?? row.code);
    const examDate = normalizeDate(row["Exam Date"] ?? row.Date ?? row.date ?? row.examDate);
    const shift = normalizeShift(row.Shift ?? row.shift);
    const username = normUser(row.Username ?? row.username ?? usernameFallback);

    if (!paperCode && !examDate) continue;

    const normalized = {
      ...row,
      "Paper Code": paperCode,
      "Exam Date": examDate,
      Date: examDate,
      Shift: shift,
      Username: username || "pawan"
    };

    const dedupKey = paperCode
      ? `${paperCode}__${examDate}__${shift.toLowerCase()}`
      : `${row._key}__${examDate}__${shift.toLowerCase()}`;
    byKey.set(dedupKey, normalized);
  }

  return Array.from(byKey.values()).sort((a, b) => {
    const d = String(a["Exam Date"]).localeCompare(String(b["Exam Date"]));
    if (d !== 0) return d;
    const s = shiftRank(a["Shift"]) - shiftRank(b["Shift"]);
    if (s !== 0) return s;
    return String(a["Paper Code"]).localeCompare(String(b["Paper Code"]));
  });
}

export async function loadMastersSummary(usernameFallback = "") {
  const centreCode = await resolveCentreCode(usernameFallback);
  if (!centreCode) {
    return { staff: 0, rooms: 0, schedule: 0, students: 0 };
  }

  const base = `centers/${centreCode}`;
  const [staffSnap, roomsSnap, scheduleRows, studentsSnap] = await Promise.all([
    get(ref(rtdb, `${base}/staff`)).catch(() => null),
    get(ref(rtdb, `${base}/rooms`)).catch(() => null),
    loadExamSchedule(usernameFallback),
    get(ref(rtdb, `${base}/students`)).catch(() => null)
  ]);

  return {
    staff: toEntries(staffSnap?.exists() ? staffSnap.val() : null).length,
    rooms: toEntries(roomsSnap?.exists() ? roomsSnap.val() : null).length,
    schedule: scheduleRows.length,
    students: toEntries(studentsSnap?.exists() ? studentsSnap.val() : null).length
  };
}
