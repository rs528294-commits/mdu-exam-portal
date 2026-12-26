import { subscribeCenterSection } from "./center-db.service.js";
import { normShift, normalizeQpid } from "./master-control.service.js";
import { normalizeDateISO } from "./seating.service.js";

function toTruthy(v) {
  if (v === true || v === 1) return true;
  const s = String(v ?? "").trim().toLowerCase();
  return s === "true" || s === "1" || s === "yes" || s === "y";
}

export function buildAnswerSheetDashboard({ memoRaw, legacyMemoRaw, fromDate = "", toDate = "", shiftFilter = "ALL" }) {
  const fISO = normalizeDateISO(fromDate);
  const tISO = normalizeDateISO(toDate);
  const sFilt = String(shiftFilter || "ALL").trim().toLowerCase();

  const shiftMap = {};
  const seen = new Set();

  const addRow = (dateVal, shiftVal, codeVal, course, subject, rollVal, statusVal, isUmc, hasExtra) => {
    const dStr = normalizeDateISO(dateVal);
    if (!dStr) return;
    if (fISO && dStr < fISO) return;
    if (tISO && dStr > tISO) return;
    const shift = normShift(shiftVal || "Morning");
    if (sFilt !== "all" && !shift.toLowerCase().includes(sFilt)) return;
    const code = normalizeQpid(codeVal) || "UNSPECIFIED";
    const roll = String(rollVal || "").trim();
    if (!roll) return;

    const uniq = `${dStr}|${shift}|${code}|${roll}`;
    if (seen.has(uniq)) return;
    seen.add(uniq);

    const dsKey = `${dStr}||${shift}`;
    if (!shiftMap[dsKey]) shiftMap[dsKey] = { date: dStr, shift, codes: {}, present: 0, absent: 0, umc: 0, extra: 0, consumed: 0, extraRolls: [] };
    if (!shiftMap[dsKey].codes[code]) shiftMap[dsKey].codes[code] = { code, course: course || "-", subject: subject || "-", total: 0, present: 0, absent: 0, umc: 0, extra: 0, consumed: 0 };

    const stLow = String(statusVal || "P").trim().toUpperCase();
    const isPres = !(stLow === "A" || stLow === "ABSENT");
    const extraUsed = isPres && isUmc && hasExtra;

    const cObj = shiftMap[dsKey].codes[code];
    const sObj = shiftMap[dsKey];
    cObj.total++;
    if (isPres) { cObj.present++; sObj.present++; } else { cObj.absent++; sObj.absent++; }
    if (isUmc) { cObj.umc++; sObj.umc++; }
    if (extraUsed) { cObj.extra++; sObj.extra++; sObj.extraRolls.push(roll); }
    cObj.consumed = cObj.present + cObj.extra;
    sObj.consumed = sObj.present + sObj.extra;
  };

  if (memoRaw && typeof memoRaw === "object") {
    Object.entries(memoRaw).forEach(([fk, codesNode]) => {
      if (!codesNode || typeof codesNode !== "object") return;
      const [fDate, fShift] = String(fk).split("_");
      Object.entries(codesNode).forEach(([code, rollMap]) => {
        if (!rollMap || typeof rollMap !== "object") return;
        Object.entries(rollMap).forEach(([roll, st]) => {
          if (!st || typeof st !== "object") return;
          addRow(fDate, fShift, code, st.course, st.subject, roll, st.status, toTruthy(st.isUmc), toTruthy(st.hasExtraSheet));
        });
      });
    });
  }

  if (legacyMemoRaw && typeof legacyMemoRaw === "object") {
    Object.values(legacyMemoRaw).forEach((row) => {
      if (!row || typeof row !== "object") return;
      addRow(
        row["Exam Date"] ?? row.date, row.Shift ?? row.shift,
        row["Paper Code"] ?? row.code, row["Class / Course"] ?? row.course,
        row["Subject Name"] ?? row.subject, row["Roll Number"] ?? row.roll,
        row.Attendance ?? row.status, toTruthy(row.UMC ?? row.isUmc), toTruthy(row["Extra Sheet"] ?? row.hasExtraSheet)
      );
    });
  }

  const shifts = Object.values(shiftMap)
    .map((s) => ({ ...s, codes: Object.values(s.codes).sort((a, b) => a.code.localeCompare(b.code)) }))
    .sort((a, b) => a.date.localeCompare(b.date) || (a.shift === "Morning" ? -1 : 1));

  const grand = shifts.reduce((acc, s) => ({
    present: acc.present + s.present,
    absent: acc.absent + s.absent,
    umc: acc.umc + s.umc,
    extra: acc.extra + s.extra,
    consumed: acc.consumed + s.consumed
  }), { present: 0, absent: 0, umc: 0, extra: 0, consumed: 0 });

  return { shifts, grand };
}

export function subscribeAnswerSheetSources(callback) {
  let memoRaw = null, legacyMemoRaw = null;
  const emit = () => callback({ memoRaw, legacyMemoRaw });
  const u1 = subscribeCenterSection("memoStates", (r) => { memoRaw = r || null; emit(); });
  const u2 = subscribeCenterSection("Memo_State_Store", (r) => { legacyMemoRaw = r || null; emit(); });
  return () => { u1?.(); u2?.(); };
}
