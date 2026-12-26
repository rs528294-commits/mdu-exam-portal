import { ref, get } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { rtdb } from "../config/firebase-config.js";
import {
  getMyCentreCode,
  getMyUsername,
  normDateISO,
  normShift,
  cleanCode,
  normUser
} from "./center-db.service.js";

function userMatches(rowUser, targetUser) {
  const r = normUser(rowUser);
  const t = normUser(targetUser);
  if (!t || !r || r === "undefined") return true;
  return r === t;
}

export async function loadAnswerSheetDashboard({ username, fromDate, toDate } = {}) {
  const centreCode = await getMyCentreCode();
  const targetUser = username || getMyUsername();
  const fStr = normDateISO(fromDate);
  const tStr = normDateISO(toDate);

  const [memosSnap, logSnap] = await Promise.all([
    get(ref(rtdb, `centers/${centreCode}/memos`)).catch(() => null),
    get(ref(rtdb, `centers/${centreCode}/answerSheetLog`)).catch(() => null)
  ]);

  const shiftMap = new Map();
  const grandTotal = { present: 0, extra: 0, consumed: 0, absent: 0, stray: 0, umc: 0 };

  const memosRaw = memosSnap?.exists() ? memosSnap.val() || {} : {};
  Object.entries(memosRaw).forEach(([fk, codesNode]) => {
    if (!codesNode || typeof codesNode !== "object") return;
    const fkParts = String(fk).split("_");
    const fallbackDate = normDateISO(fkParts[0] || "");
    const fallbackShift = normShift(fkParts.slice(1).join("_") || "Morning");

    Object.entries(codesNode).forEach(([rawCode, codeNode]) => {
      if (!codeNode || typeof codeNode !== "object") return;
      if (!userMatches(codeNode.username ?? codeNode.Username ?? "", targetUser)) return;

      const dStr = normDateISO(codeNode.date ?? codeNode["Exam Date"] ?? fallbackDate);
      const sKey = normShift(codeNode.shift ?? codeNode.Shift ?? fallbackShift);
      if (!dStr) return;
      if (fStr && dStr < fStr) return;
      if (tStr && dStr > tStr) return;

      const codeKey = cleanCode(codeNode.paperCode ?? rawCode) || "UNSPECIFIED";
      const dsKey = `${dStr}||${sKey}`;

      if (!shiftMap.has(dsKey)) {
        shiftMap.set(dsKey, {
          date: dStr,
          shift: sKey,
          codes: new Map(),
          present: 0,
          absent: 0,
          stray: 0,
          umc: 0,
          extra: 0,
          consumed: 0,
          extraRolls: new Set()
        });
      }
      const sObj = shiftMap.get(dsKey);

      const studentsObj = codeNode.students || {};
      Object.entries(studentsObj).forEach(([roll, st]) => {
        if (!st || typeof st !== "object") return;
        const cleanRoll = String(roll || "").trim();
        if (!cleanRoll) return;

        const courseFull = String(st.course || "").trim();
        const subject = String(st.subject || "").trim();

        if (!sObj.codes.has(codeKey)) {
          sObj.codes.set(codeKey, {
            code: codeKey,
            course: courseFull,
            subject,
            total: 0,
            present: 0,
            absent: 0,
            stray: 0,
            umc: 0,
            extra: 0,
            consumed: 0
          });
        }
        const cObj = sObj.codes.get(codeKey);
        if (!cObj.course && courseFull) cObj.course = courseFull;
        if (!cObj.subject && subject) cObj.subject = subject;

        const isPres = st.status !== "A";
        const isStray = Boolean(st.isStray);
        const isUmc = Boolean(st.isUmc);
        const isExtra = isPres && isUmc && Boolean(st.hasExtraSheet);

        cObj.total += 1;
        if (isPres) { cObj.present += 1; sObj.present += 1; }
        else { cObj.absent += 1; sObj.absent += 1; }
        if (isStray) { cObj.stray += 1; sObj.stray += 1; }
        if (isUmc) { cObj.umc += 1; sObj.umc += 1; }
        if (isExtra) { cObj.extra += 1; sObj.extra += 1; sObj.extraRolls.add(cleanRoll); }

        cObj.consumed = cObj.present + cObj.extra;
        sObj.consumed = sObj.present + sObj.extra;
      });
    });
  });

  // Fallback to answerSheetLog if memos node has no records in range
  if (shiftMap.size === 0 && logSnap?.exists()) {
    const logRaw = logSnap.val() || {};
    Object.entries(logRaw).forEach(([fk, row]) => {
      if (!row || typeof row !== "object") return;
      if (!userMatches(row.username ?? row.Username ?? "", targetUser)) return;
      const dStr = normDateISO(row.date ?? row["Exam Date"] ?? String(fk).split("_")[0]);
      const sKey = normShift(row.shift ?? row.Shift ?? "Morning");
      if (!dStr) return;
      if (fStr && dStr < fStr) return;
      if (tStr && dStr > tStr) return;

      const dsKey = `${dStr}||${sKey}`;
      const present = Number(row.presentCount ?? row["Present Students (Base Sheets)"] ?? 0) || 0;
      const extra = Number(row.extraSheetCount ?? row["Extra Sheets (UMC 2nd)"] ?? 0) || 0;
      const consumed = Number(row.totalConsumed ?? row["Total Sheets Consumed"] ?? (present + extra)) || 0;
      const extraRolls = new Set(
        String(row.extraRolls ?? row["Extra Sheet Roll Nos"] ?? "")
          .split(",")
          .map((x) => x.trim())
          .filter((x) => x && x.toLowerCase() !== "none")
      );
      shiftMap.set(dsKey, {
        date: dStr,
        shift: sKey,
        codes: new Map([
          ["LOG", { code: "LOG", course: "-", subject: "Summary Log", total: present, present, absent: 0, stray: 0, umc: 0, extra, consumed }]
        ]),
        present,
        absent: 0,
        stray: 0,
        umc: 0,
        extra,
        consumed,
        extraRolls
      });
    });
  }

  const sortedKeys = [...shiftMap.keys()].sort((a, b) => {
    const [da, sa] = a.split("||");
    const [db, sb] = b.split("||");
    if (da !== db) return da.localeCompare(db);
    return (sa === "Morning" ? 0 : 1) - (sb === "Morning" ? 0 : 1);
  });

  const shifts = sortedKeys.map((k) => {
    const s = shiftMap.get(k);
    const codeArr = [...s.codes.values()].sort((a, b) => a.code.localeCompare(b.code));
    grandTotal.present += s.present;
    grandTotal.absent += s.absent;
    grandTotal.stray += s.stray;
    grandTotal.umc += s.umc;
    grandTotal.extra += s.extra;
    grandTotal.consumed += s.consumed;
    return {
      date: s.date,
      shift: s.shift,
      codes: codeArr,
      present: s.present,
      absent: s.absent,
      stray: s.stray,
      umc: s.umc,
      extra: s.extra,
      consumed: s.consumed,
      extraRolls: [...s.extraRolls]
    };
  });

  return { success: true, fromDate: fStr, toDate: tStr, shifts, grandTotal };
}
