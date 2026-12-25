import { rtdb } from "../config/firebase-config.js";
import { ref, remove, set } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { getMyCentreCode, subscribeCenterSection } from "./center-db.service.js";
import { frameKey, normShift, normalizeQpid } from "./master-control.service.js";
import { normalizeDateISO } from "./seating.service.js";

function toTruthy(v) {
  if (v === true || v === 1) return true;
  if (!v) return false;
  const s = String(v).trim().toLowerCase();
  return s === "true" || s === "1" || s === "yes";
}

export function subscribeMemoShift(date, shift, callback) {
  const iso = normalizeDateISO(date);
  const fk = frameKey(iso, shift);
  return subscribeCenterSection(`memoStates/${fk}`, (raw) => {
    const statesByCode = {};
    const savedCodes = [];
    if (raw && typeof raw === "object") {
      Object.entries(raw).forEach(([rawCode, payload]) => {
        const code = normalizeQpid(payload?.paperCode ?? rawCode);
        if (!code) return;
        savedCodes.push(code);
        const students = payload?.students && typeof payload.students === "object" ? payload.students : {};
        statesByCode[code] = {};
        Object.entries(students).forEach(([roll, st]) => {
          const cleanRoll = String(roll || "").trim();
          if (!cleanRoll) return;
          const status = String(st?.status || "P").trim().toUpperCase() === "A" ? "A" : "P";
          const isUmc = toTruthy(st?.isUmc);
          statesByCode[code][cleanRoll] = {
            status,
            isStray: toTruthy(st?.isStray),
            isUmc,
            hasExtraSheet: status === "P" && isUmc && toTruthy(st?.hasExtraSheet),
            name: String(st?.name || ""),
            course: String(st?.course || ""),
            subject: String(st?.subject || "")
          };
        });
      });
    }
    callback({ statesByCode, savedCodes });
  });
}

async function syncAnswerSheetLog(centreCode, date, shift, username, memoStatesByCode) {
  const iso = normalizeDateISO(date);
  const shiftNorm = normShift(shift);
  const fk = frameKey(iso, shiftNorm);

  let presentCount = 0;
  let extraSheetCount = 0;
  const extraRolls = [];

  Object.values(memoStatesByCode || {}).forEach((payload) => {
    const students = payload?.students || {};
    Object.entries(students).forEach(([roll, st]) => {
      const cleanRoll = String(roll || "").trim();
      if (!cleanRoll) return;
      const isPresent = String(st?.status || "P").toUpperCase() !== "A";
      const hasExtra = isPresent && toTruthy(st?.isUmc) && toTruthy(st?.hasExtraSheet);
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
    const isAbsent = String(st?.status || "P").trim().toUpperCase() === "A";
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

  // Read current shift memoStates to sync answerSheetLogs accurately
  const { readCenterSection } = await import("./center-db.service.js");
  const allShift = (await readCenterSection(`memoStates/${fk}`)) || {};
  await syncAnswerSheetLog(centreCode, iso, shiftNorm, username, allShift);

  return { presentCount, absentCount, strayCount, umcCount, extraCount };
}

export async function saveAllMemoCodesForShift(date, shift, codePayloadsMap = {}, username = "") {
  let presentCount = 0;
  let absentCount = 0;
  let strayCount = 0;
  let umcCount = 0;
  let extraCount = 0;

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
