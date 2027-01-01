import { rtdb } from "../config/firebase-config.js";
import { ref, remove, set } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import {
  getMyCentreCode,
  readCenterSection,
  subscribeCenterSection
} from "./center-db.service.js";
import { frameKey, normShift, normalizeQpid } from "./master-control.service.js";
import { normalizeDateISO } from "./seating.service.js";

function toTruthy(v) {
  if (v === true || v === 1) return true;
  if (!v) return false;
  const s = String(v).trim().toLowerCase();
  return s === "true" || s === "1" || s === "yes" || s === "y" || s === "locked";
}

function parseAttendanceStatus(raw) {
  const s = String(raw ?? "").trim().toLowerCase();
  if (s === "a" || s === "absent" || s === "ab" || s === "0" || s === "false") return "A";
  return "P";
}

function normalizeFrameKeyAny(date, shift) {
  const iso = normalizeDateISO(date);
  return frameKey(iso, shift);
}

function parseMemoNode(raw, targetIso, targetShiftNorm) {
  const statesByCode = {};
  const savedCodes = new Set();

  if (!raw || typeof raw !== "object") {
    return { statesByCode, savedCodes: [] };
  }

  const entries = Object.entries(raw);
  const looksLikeFlatRows = entries.some(([, v]) =>
    v &&
    typeof v === "object" &&
    (v["Roll Number"] !== undefined || v.rollNumber !== undefined || v.Attendance !== undefined)
  );

  if (looksLikeFlatRows) {
    entries.forEach(([, row]) => {
      if (!row || typeof row !== "object") return;
      const rDate = normalizeDateISO(row["Exam Date"] ?? row.Date ?? row.date ?? "");
      const rShift = normShift(row.Shift ?? row.shift ?? "Morning");
      if (targetIso && rDate !== targetIso) return;
      if (targetShiftNorm && rShift !== targetShiftNorm) return;

      const code = normalizeQpid(row["Paper Code"] ?? row.paperCode ?? row.code ?? "");
      const roll = String(row["Roll Number"] ?? row.RollNo ?? row.roll ?? "").trim();
      if (!code || !roll) return;

      savedCodes.add(code);
      statesByCode[code] ||= {};
      const status = parseAttendanceStatus(row.Attendance ?? row.status);
      const isUmc = toTruthy(row.UMC ?? row.isUmc);
      const isStray = toTruthy(row["Stray Case"] ?? row.isStray);
      const hasExtraSheet = status === "P" && isUmc && toTruthy(row["Extra Sheet"] ?? row.hasExtraSheet);

      statesByCode[code][roll] = {
        status,
        isStray,
        isUmc,
        hasExtraSheet,
        name: String(row["Student Name"] ?? row.name ?? ""),
        course: String(row["Class / Course"] ?? row.course ?? ""),
        subject: String(row["Subject Name"] ?? row.subject ?? "")
      };
    });
    return { statesByCode, savedCodes: [...savedCodes] };
  }

  entries.forEach(([rawCode, payload]) => {
    const code = normalizeQpid(payload?.paperCode ?? rawCode);
    if (!code) return;
    savedCodes.add(code);
    const students = payload?.students && typeof payload.students === "object" ? payload.students : {};
    statesByCode[code] = {};
    Object.entries(students).forEach(([roll, st]) => {
      const cleanRoll = String(roll || "").trim();
      if (!cleanRoll) return;
      const status = parseAttendanceStatus(st?.status ?? st?.Attendance);
      const isUmc = toTruthy(st?.isUmc ?? st?.UMC);
      statesByCode[code][cleanRoll] = {
        status,
        isStray: toTruthy(st?.isStray ?? st?.["Stray Case"]),
        isUmc,
        hasExtraSheet: status === "P" && isUmc && toTruthy(st?.hasExtraSheet ?? st?.["Extra Sheet"]),
        name: String(st?.name ?? st?.["Student Name"] ?? ""),
        course: String(st?.course ?? st?.["Class / Course"] ?? ""),
        subject: String(st?.subject ?? st?.["Subject Name"] ?? "")
      };
    });
  });

  return { statesByCode, savedCodes: [...savedCodes] };
}

export function subscribeMemoShift(date, shift, callback) {
  const iso = normalizeDateISO(date);
  const shiftNorm = normShift(shift);
  const fk = frameKey(iso, shiftNorm);

  let primaryData = null;
  let legacyData = null;

  const emit = () => {
    const p = parseMemoNode(primaryData, iso, shiftNorm);
    const l = parseMemoNode(legacyData, iso, shiftNorm);

    const statesByCode = { ...l.statesByCode };
    const codesSet = new Set(l.savedCodes);

    Object.entries(p.statesByCode).forEach(([code, rollMap]) => {
      statesByCode[code] = { ...(statesByCode[code] || {}), ...rollMap };
      codesSet.add(code);
    });

    callback({ statesByCode, savedCodes: [...codesSet] });
  };

  const unsubPrimary = subscribeCenterSection(`memoStates/${fk}`, (raw) => {
    primaryData = raw || null;
    emit();
  });

  const unsubLegacy = subscribeCenterSection("Memo_State_Store", (raw) => {
    legacyData = raw || null;
    emit();
  });

  return () => {
    unsubPrimary?.();
    unsubLegacy?.();
  };
}

async function syncAnswerSheetLog(centreCode, date, shift, username, memoStatesByCode) {
  const iso = normalizeDateISO(date);
  const shiftNorm = normShift(shift);
  const fk = frameKey(iso, shiftNorm);

  let presentCount = 0;
  let extraSheetCount = 0;
  const extraRolls = [];

  Object.values(memoStatesByCode || {}).forEach((payload) => {
    if (!payload || typeof payload !== "object") return;
    const students = payload?.students && typeof payload.students === "object" ? payload.students : {};
    Object.entries(students).forEach(([roll, st]) => {
      const cleanRoll = String(roll || "").trim();
      if (!cleanRoll) return;
      const isPresent = parseAttendanceStatus(st?.status ?? st?.Attendance) !== "A";
      const hasExtra = isPresent && toTruthy(st?.isUmc ?? st?.UMC) && toTruthy(st?.hasExtraSheet ?? st?.["Extra Sheet"]);
      if (isPresent) presentCount++;
      if (hasExtra) {
        extraSheetCount++;
        if (!extraRolls.includes(cleanRoll)) extraRolls.push(cleanRoll);
      }
    });
  });

  await set(ref(rtdb, `centers/${centreCode}/answerSheetLogs/${fk}`), {
    username,
    date: iso,
    shift: shiftNorm,
    presentCount,
    extraSheetCount,
    totalConsumed: presentCount + extraSheetCount,
    extraRolls: extraRolls.join(", "),
    updatedAt: new Date().toISOString()
  });
}

export async function saveMemoCodeState(date, shift, paperCode, studentStates = {}, username = "") {
  const centreCode = await getMyCentreCode();
  const iso = normalizeDateISO(date);
  const shiftNorm = normShift(shift);
  const fk = frameKey(iso, shiftNorm);
  const code = normalizeQpid(paperCode);
  if (!code) throw new Error("Paper Code / QPID missing");

  const cleanStates = {};
  let presentCount = 0;
  let absentCount = 0;
  let strayCount = 0;
  let umcCount = 0;
  let extraCount = 0;

  Object.entries(studentStates || {}).forEach(([roll, st]) => {
    const cleanRoll = String(roll || "").trim();
    if (!cleanRoll) return;
    const isAbsent = parseAttendanceStatus(st?.status) === "A";
    const isStray = toTruthy(st?.isStray);
    const isUmc = toTruthy(st?.isUmc);
    const hasExtraSheet = !isAbsent && isUmc && toTruthy(st?.hasExtraSheet);

    if (isAbsent) absentCount++;
    else presentCount++;
    if (isStray) strayCount++;
    if (isUmc) umcCount++;
    if (hasExtraSheet) extraCount++;

    cleanStates[cleanRoll] = {
      status: isAbsent ? "A" : "P",
      isStray,
      isUmc,
      hasExtraSheet,
      name: String(st?.name || ""),
      course: String(st?.course || ""),
      subject: String(st?.subject || "")
    };
  });

  const safeCodeKey = code.replace(/[.#$/\[\]]/g, "_");
  await set(ref(rtdb, `centers/${centreCode}/memoStates/${fk}/${safeCodeKey}`), {
    username,
    date: iso,
    shift: shiftNorm,
    paperCode: code,
    students: cleanStates,
    updatedAt: new Date().toISOString()
  });

  const allShift = (await readCenterSection(`memoStates/${fk}`)) || {};
  await syncAnswerSheetLog(centreCode, iso, shiftNorm, username, allShift);

  return { presentCount, absentCount, strayCount, umcCount, extraCount };
}

export async function saveAllMemoCodesForShift(date, shift, codePayloadsMap = {}, username = "") {
  let presentCount = 0, absentCount = 0, strayCount = 0, umcCount = 0, extraCount = 0;
  for (const [code, states] of Object.entries(codePayloadsMap || {})) {
    const r = await saveMemoCodeState(date, shift, code, states, username);
    presentCount += r.presentCount;
    absentCount += r.absentCount;
    strayCount += r.strayCount;
    umcCount += r.umcCount;
    extraCount += r.extraCount;
  }
  return { presentCount, absentCount, strayCount, umcCount, extraCount };
}

export async function clearMemoShift(date, shift) {
  const centreCode = await getMyCentreCode();
  const iso = normalizeDateISO(date);
  const fk = frameKey(iso, shift);
  await remove(ref(rtdb, `centers/${centreCode}/memoStates/${fk}`));
  await set(ref(rtdb, `centers/${centreCode}/answerSheetLogs/${fk}`), {
    username: "",
    date: iso,
    shift: normShift(shift),
    presentCount: 0,
    extraSheetCount: 0,
    totalConsumed: 0,
    extraRolls: "",
    updatedAt: new Date().toISOString()
  });
}

export async function importLegacyMemoAndLocksFromWorkbook(workbook, username = "") {
  const centreCode = await getMyCentreCode();
  const targetUser = String(username || "").trim().toLowerCase();
  const sheetToRows = (name) =>
    workbook?.Sheets?.[name] ? window.XLSX.utils.sheet_to_json(workbook.Sheets[name]) : [];

  const sameUser = (row) => {
    const rowUser = String(row?.Username ?? row?.username ?? "").trim().toLowerCase();
    if (!targetUser || !rowUser) return true;
    return rowUser === targetUser;
  };

  const memoRows = sheetToRows("Memo_State_Store").filter(sameUser);
  const lockRows = sheetToRows("Locks_Master").filter(sameUser);
  const codeLockRows = sheetToRows("Code_Locks_Master").filter(sameUser);

  const grouped = new Map();
  for (const r of memoRows) {
    const iso = normalizeDateISO(r["Exam Date"] ?? r.Date ?? r.date ?? "");
    const shiftNorm = normShift(r.Shift ?? r.shift ?? "Morning");
    const code = normalizeQpid(r["Paper Code"] ?? r.paperCode ?? r.code ?? "");
    const roll = String(r["Roll Number"] ?? r.RollNo ?? r.roll ?? "").trim();
    if (!iso || !code || !roll) continue;

    const fk = frameKey(iso, shiftNorm);
    const key = `${fk}__${code}`;
    if (!grouped.has(key)) {
      grouped.set(key, { fk, iso, shiftNorm, code, students: {} });
    }
    const status = parseAttendanceStatus(r.Attendance ?? r.status);
    const isUmc = toTruthy(r.UMC ?? r.isUmc);
    const isStray = toTruthy(r["Stray Case"] ?? r.isStray);
    const hasExtraSheet = status === "P" && isUmc && toTruthy(r["Extra Sheet"] ?? r.hasExtraSheet);
    grouped.get(key).students[roll] = {
      status,
      isStray,
      isUmc,
      hasExtraSheet,
      name: String(r["Student Name"] ?? r.name ?? ""),
      course: String(r["Class / Course"] ?? r.course ?? ""),
      subject: String(r["Subject Name"] ?? r.subject ?? "")
    };
  }

  for (const g of grouped.values()) {
    const safeCode = g.code.replace(/[.#$/\[\]]/g, "_");
    await set(ref(rtdb, `centers/${centreCode}/memoStates/${g.fk}/${safeCode}`), {
      username,
      date: g.iso,
      shift: g.shiftNorm,
      paperCode: g.code,
      students: g.students,
      updatedAt: new Date().toISOString()
    });
  }

  let locksImported = 0;
  for (const r of lockRows) {
    const iso = normalizeDateISO(r.Date ?? r["Exam Date"] ?? r.date ?? "");
    const shiftNorm = normShift(r.Shift ?? r.shift ?? "Morning");
    const modKey = String(r.ModuleKey ?? r.moduleKey ?? "").trim().toLowerCase();
    if (!iso || !modKey) continue;
    const fk = frameKey(iso, shiftNorm);
    await set(ref(rtdb, `centers/${centreCode}/locks/${fk}/${modKey}`), {
      locked: toTruthy(r.IsLocked ?? r.locked),
      updatedBy: username,
      updatedAt: new Date().toISOString()
    });
    locksImported++;
  }

  let codeLocksImported = 0;
  for (const r of codeLockRows) {
    const iso = normalizeDateISO(r.Date ?? r["Exam Date"] ?? r.date ?? "");
    const shiftNorm = normShift(r.Shift ?? r.shift ?? "Morning");
    const code = normalizeQpid(r.PaperCode ?? r.paperCode ?? r.code ?? "");
    if (!code) continue;
    const targetFk = iso ? frameKey(iso, shiftNorm) : normalizeFrameKeyAny(r.Date, r.Shift);
    await set(ref(rtdb, `centers/${centreCode}/codeLocks/${targetFk}/${code}`), {
      locked: toTruthy(r.IsLocked ?? r.locked),
      updatedBy: username,
      updatedAt: new Date().toISOString()
    });
    codeLocksImported++;
  }

  return { memoGroupsImported: grouped.size, locksImported, codeLocksImported };
}
