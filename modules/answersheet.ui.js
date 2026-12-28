import { ref, get } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { rtdb } from "../config/firebase-config.js";

function esc(v) {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function normDateISO(val) {
  if (!val && val !== 0) return "";
  const s = String(val).trim();
  if (/^\d{4}[-/]\d{2}[-/]\d{2}/.test(s)) return s.slice(0, 10).replace(/\//g, "-");
  const m = s.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : s.slice(0, 10);
}

function normShift(val) {
  const s = String(val || "Morning").trim().toLowerCase();
  return s.includes("even") || s === "e" ? "Evening" : "Morning";
}

function normCode(val) {
  return String(val ?? "").replace(/\.0$/, "").trim();
}

function normUser(u) {
  return String(u || "").trim().toLowerCase();
}

function isTruthy(v) {
  if (v === true || v === 1) return true;
  if (!v) return false;
  const s = String(v).trim().toLowerCase();
  return s === "true" || s === "1" || s === "yes";
}

function fmtDate(iso) {
  const p = String(iso || "").split("-");
  return p.length === 3 && p[0].length === 4 ? `${p[2]}-${p[1]}-${p[0]}` : iso || "";
}

function parseFrameKey(key) {
  const m = String(key || "").trim().match(/^(\d{4}-\d{2}-\d{2})[_\s|]+(morning|evening|m|e)$/i);
  if (!m) return { date: "", shift: "" };
  return { date: normDateISO(m[1]), shift: normShift(m[2]) };
}

function buildScheduleMetaMap(rawSched, targetUser, ignoreUser) {
  const map = {};
  if (!rawSched || typeof rawSched !== "object") return map;
  const tUser = normUser(targetUser);

  Object.values(rawSched).forEach((item) => {
    if (!item || typeof item !== "object") return;
    const u = normUser(item.Username ?? item.username ?? "");
    if (!ignoreUser && u && tUser && u !== "undefined" && u !== tUser) return;
    const code = normCode(item["Paper Code"] ?? item.paperCode ?? item.code ?? "");
    const dt = normDateISO(item["Exam Date"] ?? item.examDate ?? item.Date ?? item.date ?? "");
    const sh = normShift(item.Shift ?? item.shift ?? "Morning");
    if (!code) return;
    const meta = {
      course: String(item.Class ?? item.Course ?? item.course ?? "").trim(),
      subject: String(item.Subject ?? item.subject ?? "").trim()
    };
    if (dt) map[`${dt}||${sh}||${code}`] = meta;
    if (!map[code]) map[code] = meta;
  });
  return map;
}

function buildFromMemoStates(rawMemo, fDate, tDate, sFilter, targetUser, schedMeta, ignoreUser) {
  const shiftMap = {};
  const seenStudentRows = {};
  if (!rawMemo || typeof rawMemo !== "object") return [];
  const tUser = normUser(targetUser);

  const ingestCodeObj = (dt, sh, codeKey, info) => {
    if (!info || typeof info !== "object") return;
    const u = normUser(info.username ?? info.Username ?? "");
    if (!ignoreUser && u && tUser && u !== "undefined" && u !== tUser) return;

    const cleanDate = normDateISO(info.date ?? info.Date ?? dt);
    const cleanShift = normShift(info.shift ?? info.Shift ?? sh);
    if (!cleanDate) return;
    if (fDate && cleanDate < fDate) return;
    if (tDate && cleanDate > tDate) return;
    if (sFilter !== "ALL" && cleanShift.toUpperCase() !== sFilter) return;

    const cStr = normCode(info.paperCode ?? info.PaperCode ?? codeKey) || "UNSPECIFIED";
    const meta = schedMeta[`${cleanDate}||${cleanShift}||${cStr}`] || schedMeta[cStr] || {};
    const dsKey = `${cleanDate}||${cleanShift}`;

    if (!shiftMap[dsKey]) {
      shiftMap[dsKey] = {
        date: cleanDate,
        shift: cleanShift,
        codes: {},
        present: 0,
        absent: 0,
        stray: 0,
        umc: 0,
        extra: 0,
        consumed: 0,
        extraRolls: []
      };
    }

    const studentsObj = info.students && typeof info.students === "object" ? info.students : {};
    Object.entries(studentsObj).forEach(([rollKey, st]) => {
      if (!st || typeof st !== "object") return;
      const roll = String(st.roll ?? st.rollNumber ?? rollKey ?? "").trim();
      if (!roll) return;

      const course = String(st.course ?? info.course ?? meta.course ?? "-").trim() || "-";
      const subject = String(st.subject ?? info.subject ?? meta.subject ?? "-").trim() || "-";
      const statusRaw = String(st.status ?? st.attendance ?? "P").trim().toUpperCase();
      const isPres = statusRaw !== "A" && statusRaw !== "ABSENT";
      const isStray = isTruthy(st.isStray ?? st.stray);
      const isUmc = isTruthy(st.isUmc ?? st.umc);
      const isExtra = isPres && isUmc && isTruthy(st.hasExtraSheet ?? st.extraSheet);

      if (!shiftMap[dsKey].codes[cStr]) {
        shiftMap[dsKey].codes[cStr] = {
          code: cStr,
          course,
          subject,
          total: 0,
          present: 0,
          absent: 0,
          stray: 0,
          umc: 0,
          extra: 0,
          consumed: 0
        };
      }

      const cObj = shiftMap[dsKey].codes[cStr];
      const sObj = shiftMap[dsKey];
      const uniqKey = `${dsKey}||${cStr}||${roll}`;
      const prev = seenStudentRows[uniqKey];

      if (prev) {
        cObj.total -= 1;
        if (prev.isPres) { cObj.present -= 1; sObj.present -= 1; }
        else { cObj.absent -= 1; sObj.absent -= 1; }
        if (prev.isStray) { cObj.stray -= 1; sObj.stray -= 1; }
        if (prev.isUmc) { cObj.umc -= 1; sObj.umc -= 1; }
        if (prev.isExtra) {
          cObj.extra -= 1;
          sObj.extra -= 1;
          const idxR = sObj.extraRolls.indexOf(roll);
          if (idxR !== -1) sObj.extraRolls.splice(idxR, 1);
        }
      }

      cObj.total += 1;
      if (isPres) { cObj.present += 1; sObj.present += 1; }
      else { cObj.absent += 1; sObj.absent += 1; }
      if (isStray) { cObj.stray += 1; sObj.stray += 1; }
      if (isUmc) { cObj.umc += 1; sObj.umc += 1; }
      if (isExtra) {
        cObj.extra += 1;
        sObj.extra += 1;
        if (!sObj.extraRolls.includes(roll)) sObj.extraRolls.push(roll);
      }

      seenStudentRows[uniqKey] = { isPres, isStray, isUmc, isExtra };
      cObj.consumed = cObj.present + cObj.extra;
      sObj.consumed = sObj.present + sObj.extra;
    });
  };

  Object.entries(rawMemo).forEach(([frameKey, frameVal]) => {
    if (!frameVal || typeof frameVal !== "object") return;
    const kp = parseFrameKey(frameKey);
    if (Array.isArray(frameVal.items)) {
      const byCode = {};
      frameVal.items.forEach((it) => {
        if (!it || typeof it !== "object") return;
        const c = normCode(it.code ?? it.paperCode ?? frameVal.paperCode ?? "UNSPECIFIED") || "UNSPECIFIED";
        const roll = String(it.roll ?? it.rollNumber ?? "").trim();
        if (!roll) return;
        byCode[c] ||= {};
        const isAbs = Boolean(it.absent) || it.present === false || String(it.status || "").toUpperCase() === "A";
        byCode[c][roll] = {
          roll,
          status: isAbs ? "A" : "P",
          isStray: Boolean(it.stray),
          isUmc: Boolean(it.umc),
          hasExtraSheet: !isAbs && Boolean(it.umc) && Boolean(it.extraSheet),
          course: it.course || frameVal.course || "",
          subject: it.subject || frameVal.subject || ""
        };
      });
      Object.entries(byCode).forEach(([c, studentsMap]) => {
        ingestCodeObj(frameVal.date || kp.date, frameVal.shift || kp.shift, c, {
          username: frameVal.username,
          date: frameVal.date || kp.date,
          shift: frameVal.shift || kp.shift,
          paperCode: c,
          students: studentsMap
        });
      });
    } else if (frameVal.students && typeof frameVal.students === "object") {
      ingestCodeObj(kp.date, kp.shift, frameVal.paperCode ?? frameKey, frameVal);
    } else {
      Object.entries(frameVal).forEach(([codeKey, info]) => {
        ingestCodeObj(kp.date, kp.shift, codeKey, info);
      });
    }
  });

  return Object.keys(shiftMap)
    .sort((a, b) => {
      const [da, sa] = a.split("||");
      const [db, sb] = b.split("||");
      if (da !== db) return da.localeCompare(db);
      return (sa === "Morning" ? 0 : 1) - (sb === "Morning" ? 0 : 1);
    })
    .map((k) => {
      const sm = shiftMap[k];
      const codes = Object.keys(sm.codes).sort().map((ck) => sm.codes[ck]);
      return { ...sm, codes };
    });
}

function buildFromAnswerBooks(rawBooks, fDate, tDate, sFilter, targetUser, ignoreUser) {
  if (!rawBooks || typeof rawBooks !== "object") return [];
  const tUser = normUser(targetUser);
  const shiftMap = {};

  Object.values(rawBooks).forEach((row) => {
    if (!row || typeof row !== "object") return;
    const u = normUser(row.Username ?? row.username ?? "");
    if (!ignoreUser && u && tUser && u !== "undefined" && u !== tUser) return;

    const dt = normDateISO(row["Exam Date"] ?? row.date ?? "");
    const sh = normShift(row.Shift ?? row.shift ?? "Morning");
    if (!dt) return;
    if (fDate && dt < fDate) return;
    if (tDate && dt > tDate) return;
    if (sFilter !== "ALL" && sh.toUpperCase() !== sFilter) return;

    const present = Number(row["Present Students (Base Sheets)"] ?? row.presentCount ?? 0) || 0;
    const extra = Number(row["Extra Sheets (UMC 2nd)"] ?? row.extraCount ?? 0) || 0;
    const consumed = Number(row["Total Sheets Consumed"] ?? (present + extra)) || (present + extra);
    const rollsRaw = String(row["Extra Sheet Roll Nos"] ?? "").trim();
    const extraRolls = rollsRaw && rollsRaw.toLowerCase() !== "none"
      ? rollsRaw.split(/,\s*/).filter(Boolean)
      : [];

    const dsKey = `${dt}||${sh}`;
    if (!shiftMap[dsKey]) {
      shiftMap[dsKey] = {
        date: dt,
        shift: sh,
        codes: [{
          code: "LOG",
          course: "Answer_Sheet_Log",
          subject: "Shift Consumption",
          total: present,
          present,
          absent: 0,
          stray: 0,
          umc: extra,
          extra,
          consumed
        }],
        present,
        absent: 0,
        stray: 0,
        umc: extra,
        extra,
        consumed,
        extraRolls
      };
    }
  });

  return Object.keys(shiftMap)
    .sort((a, b) => {
      const [da, sa] = a.split("||");
      const [db, sb] = b.split("||");
      if (da !== db) return da.localeCompare(db);
      return (sa === "Morning" ? 0 : 1) - (sb === "Morning" ? 0 : 1);
    })
    .map((k) => shiftMap[k]);
}

function mergeShiftsPreferMemo(memoShifts, bookShifts) {
  const byKey = {};
  (bookShifts || []).forEach((s) => { byKey[`${s.date}||${s.shift}`] = s; });
  (memoShifts || []).forEach((s) => { byKey[`${s.date}||${s.shift}`] = s; });
  return Object.keys(byKey)
    .sort((a, b) => {
      const [da, sa] = a.split("||");
      const [db, sb] = b.split("||");
      if (da !== db) return da.localeCompare(db);
      return (sa === "Morning" ? 0 : 1) - (sb === "Morning" ? 0 : 1);
    })
    .map((k) => byKey[k]);
}

export function mountAnswerSheetModule(container, ctx = {}) {
  const prof = window.mduPortal?.getProfile?.() || {};
  const centreCode = String(ctx.centreCode || prof.centreCode || "819").trim();
  const userKey = normUser(ctx.username || prof.username || "pawan");
  const rangeStorageKey = `mdu_ans_range_${centreCode}_${userKey}`;

  let lastShifts = [];

  container.innerHTML = `
    <style>
      .ans-card { background: #fff; color: #000; border: 1.5px solid #000; border-radius: 6px; padding: 12px 14px; margin-bottom: 12px; }
      .ans-card table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
      .ans-card th, .ans-card td { border: 1px solid #cbd5e1; padding: 5px 7px; }
      .ans-card th { background: #f1f5f9; text-align: left; }
      .ans-strip { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 8px; margin-top: 8px; }
      .ans-kpi { background: #fff; border: 1px solid #cbd5e1; border-radius: 6px; padding: 8px 10px; font-size: 13px; font-weight: 700; }
    </style>

    <div class="subbox row" style="justify-content:space-between;">
      <div class="row">
        <h3 style="margin:0;">7. Answer Sheet Record</h3>
        <span class="badge badge-base">Centre ${esc(centreCode)}</span>
      </div>
      <div class="row">
        <button type="button" id="ansExcelBtn" class="secondary">Download Excel (.xlsx)</button>
        <button type="button" id="ansPrintBtn" class="ghost">Print / Save PDF</button>
      </div>
    </div>

    <div id="ansErr" class="err"></div>
    <div id="ansOk" class="ok"></div>

    <div class="subbox">
      <div class="row">
        <label class="small fw-bold">From: <input id="ansFromDate" type="date" /></label>
        <label class="small fw-bold">To: <input id="ansToDate" type="date" /></label>
        <select id="ansShiftFilter">
          <option value="ALL" selected>All Shifts (Morning + Evening)</option>
          <option value="Morning">Morning Shift Only</option>
          <option value="Evening">Evening Shift Only</option>
        </select>
        <button type="button" id="ansGenBtn">Generate Record</button>
      </div>
      <div id="ansGrandStrip" class="ans-strip">
        <div class="ans-kpi">Present (Base): <span id="ansKpiP">0</span></div>
        <div class="ans-kpi">Extra Sheets (UMC): <span id="ansKpiE">0</span></div>
        <div class="ans-kpi">Total Consumed: <span id="ansKpiC">0</span></div>
        <div class="ans-kpi">Absent / UMC: <span id="ansKpiAU">0 / 0</span></div>
      </div>
    </div>

    <div id="ansArea" style="margin-top:12px;">
      <div class="small" style="text-align:center;color:#64748b;padding:16px;">Loading Answer Sheet record...</div>
    </div>
  `;

  const fromEl = container.querySelector("#ansFromDate");
  const toEl = container.querySelector("#ansToDate");
  const shiftEl = container.querySelector("#ansShiftFilter");
  const areaEl = container.querySelector("#ansArea");

  const setErr = (m) => {
    container.querySelector("#ansErr").textContent = m || "";
    if (m) container.querySelector("#ansOk").textContent = "";
  };
  const setOk = (m) => {
    container.querySelector("#ansOk").textContent = m || "";
    if (m) container.querySelector("#ansErr").textContent = "";
  };

  function saveRangeLocal() {
    try {
      localStorage.setItem(rangeStorageKey, JSON.stringify({
        fromDate: normDateISO(fromEl.value),
        toDate: normDateISO(toEl.value),
        shift: shiftEl.value || "ALL"
      }));
    } catch (_) {}
  }

  function restoreRangeLocal() {
    try {
      const raw = localStorage.getItem(rangeStorageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.fromDate) fromEl.value = normDateISO(parsed.fromDate);
        if (parsed?.toDate) toEl.value = normDateISO(parsed.toDate);
        if (parsed?.shift) shiftEl.value = parsed.shift;
      }
    } catch (_) {}
    if (!fromEl.value) fromEl.value = "2026-12-11";
    if (!toEl.value) toEl.value = "2026-12-29";
  }

  function updateKpis(shifts) {
    let gP = 0, gE = 0, gC = 0, gA = 0, gU = 0;
    shifts.forEach((sh) => {
      gP += sh.present || 0;
      gE += sh.extra || 0;
      gC += sh.consumed || 0;
      gA += sh.absent || 0;
      gU += sh.umc || 0;
    });
    container.querySelector("#ansKpiP").textContent = String(gP);
    container.querySelector("#ansKpiE").textContent = String(gE);
    container.querySelector("#ansKpiC").textContent = String(gC);
    container.querySelector("#ansKpiAU").textContent = `${gA} / ${gU}`;
    return { gP, gE, gC, gA, gU };
  }

  async function generateRecord() {
    saveRangeLocal();
    const fDate = normDateISO(fromEl.value);
    const tDate = normDateISO(toEl.value);
    const sFilter = (shiftEl.value || "ALL").toUpperCase();
    if (fDate && tDate && fDate > tDate) return setErr("From Date, To Date se badi nahi ho sakti.");

    setErr("");
    areaEl.innerHTML = `<div class="small" style="text-align:center;padding:14px;">Loading Answer Sheet record from RTDB...</div>`;

    const [memoStatesSnap, memosSnap, booksSnap, schedSnap] = await Promise.all([
      get(ref(rtdb, `centers/${centreCode}/memoStates`)).catch(() => null),
      get(ref(rtdb, `centers/${centreCode}/memos`)).catch(() => null),
      get(ref(rtdb, `centers/${centreCode}/answerBooks`)).catch(() => null),
      get(ref(rtdb, `centers/${centreCode}/examSchedule`)).catch(() => null)
    ]);

    const schedMeta = schedSnap?.exists() ? buildScheduleMetaMap(schedSnap.val(), userKey, true) : {};
    const memoStatesRaw = memoStatesSnap?.exists() ? memoStatesSnap.val() : null;
    const memosRaw = memosSnap?.exists() ? memosSnap.val() : null;
    const booksRaw = booksSnap?.exists() ? booksSnap.val() : null;

    const statesShifts = memoStatesRaw
      ? (buildFromMemoStates(memoStatesRaw, fDate, tDate, sFilter, userKey, schedMeta, false).length
          ? buildFromMemoStates(memoStatesRaw, fDate, tDate, sFilter, userKey, schedMeta, false)
          : buildFromMemoStates(memoStatesRaw, fDate, tDate, sFilter, userKey, schedMeta, true))
      : [];
    const directMemoShifts = memosRaw
      ? (buildFromMemoStates(memosRaw, fDate, tDate, sFilter, userKey, schedMeta, false).length
          ? buildFromMemoStates(memosRaw, fDate, tDate, sFilter, userKey, schedMeta, false)
          : buildFromMemoStates(memosRaw, fDate, tDate, sFilter, userKey, schedMeta, true))
      : [];
    let memoShifts = mergeShiftsPreferMemo(directMemoShifts, statesShifts);

    let bookShifts = booksRaw ? buildFromAnswerBooks(booksRaw, fDate, tDate, sFilter, userKey, false) : [];
    if (!bookShifts.length && booksRaw) bookShifts = buildFromAnswerBooks(booksRaw, fDate, tDate, sFilter, userKey, true);

    const shifts = mergeShiftsPreferMemo(memoShifts, bookShifts);

    if (!shifts.length) {
      const allMemoRaw = { ...(memoStatesRaw || {}), ...(memosRaw || {}) };
      const allMemo = Object.keys(allMemoRaw).length ? buildFromMemoStates(allMemoRaw, "", "", "ALL", userKey, schedMeta, true) : [];
      const allBooks = booksRaw ? buildFromAnswerBooks(booksRaw, "", "", "ALL", userKey, true) : [];
      const allMerged = mergeShiftsPreferMemo(allMemo, allBooks);
      lastShifts = [];
      updateKpis([]);
      const hint = allMerged.length
        ? `Available dates in RTDB: ${fmtDate(allMerged[0].date)} to ${fmtDate(allMerged[allMerged.length - 1].date)}.`
        : "";
      areaEl.innerHTML = `<div class="err">Is Date Range aur Shift mein koi saved Memo / Answer Sheet record nahi mila. ${esc(hint)}</div>`;
      return setErr(`Is Date Range aur Shift mein koi saved Memo / Answer Sheet record nahi mila. ${hint}`);
    }

    lastShifts = shifts;
    const { gP, gE, gC, gA, gU } = updateKpis(shifts);

    const dateOrder = [];
    const byDate = {};
    shifts.forEach((sh) => {
      if (!byDate[sh.date]) {
        byDate[sh.date] = [];
        dateOrder.push(sh.date);
      }
      byDate[sh.date].push(sh);
    });

    const cardsHtml = dateOrder.map((d) => {
      const dShifts = byDate[d];
      let dayTotal = 0, dayP = 0, dayA = 0, dayU = 0, dayE = 0, dayC = 0;

      const shiftBlocks = dShifts.map((sh) => {
        const sTot = (sh.present || 0) + (sh.absent || 0);
        dayTotal += sTot;
        dayP += sh.present || 0;
        dayA += sh.absent || 0;
        dayU += sh.umc || 0;
        dayE += sh.extra || 0;
        dayC += sh.consumed || 0;

        const codeRows = (sh.codes || []).map((c) => `
          <tr>
            <td><b>${esc(c.code)}</b></td>
            <td>${esc(c.course || "-")}</td>
            <td>${esc(c.subject || "-")}</td>
            <td style="text-align:center;">${c.total}</td>
            <td style="text-align:center;"><b>${c.present}</b></td>
            <td style="text-align:center;">${c.absent}</td>
            <td style="text-align:center;">${c.umc}</td>
            <td style="text-align:center;"><b>${c.extra}</b></td>
            <td style="text-align:center;"><b>${c.consumed}</b></td>
          </tr>
        `).join("");

        const extraRollsTxt = sh.extraRolls?.length ? sh.extraRolls.join(", ") : "None";
        return `
          <div style="margin-bottom:10px;">
            <div class="row" style="justify-content:space-between;margin-bottom:4px;">
              <span class="badge badge-base">${esc(sh.shift)} Shift</span>
              <span class="small fw-bold">Extra Sheet Rolls: ${esc(extraRollsTxt)}</span>
            </div>
            <table>
              <thead>
                <tr>
                  <th>Paper Code</th><th>Course</th><th>Subject</th>
                  <th style="text-align:center;">Total</th><th style="text-align:center;">Present</th>
                  <th style="text-align:center;">Absent</th><th style="text-align:center;">UMC</th>
                  <th style="text-align:center;">Extra</th><th style="text-align:center;">Consumed</th>
                </tr>
              </thead>
              <tbody>
                ${codeRows}
                <tr style="background:#f8fafc;font-weight:700;">
                  <td colspan="3" style="text-align:right;">${esc(sh.shift)} Shift Total:</td>
                  <td style="text-align:center;">${sTot}</td>
                  <td style="text-align:center;">${sh.present}</td>
                  <td style="text-align:center;">${sh.absent}</td>
                  <td style="text-align:center;">${sh.umc}</td>
                  <td style="text-align:center;">${sh.extra}</td>
                  <td style="text-align:center;">${sh.consumed}</td>
                </tr>
              </tbody>
            </table>
          </div>
        `;
      }).join("");

      return `
        <div class="ans-card">
          <div style="font-weight:700;border-bottom:1px solid #cbd5e1;padding-bottom:6px;margin-bottom:8px;">
            Date: ${esc(fmtDate(d))}
          </div>
          ${shiftBlocks}
          <div class="row" style="justify-content:space-between;background:#0f172a;color:#fff;padding:6px 10px;border-radius:4px;font-size:12.5px;font-weight:700;">
            <span>Day Total (${esc(fmtDate(d))})</span>
            <span>Total: ${dayTotal} | P: ${dayP} | A: ${dayA} | UMC: ${dayU} | Extra: ${dayE} | Consumed: ${dayC}</span>
          </div>
        </div>
      `;
    }).join("");

    areaEl.innerHTML = `
      ${cardsHtml}
      <div class="row" style="justify-content:space-between;background:#14532d;color:#fff;padding:10px 14px;border-radius:6px;font-weight:700;">
        <span>GRAND TOTAL (${esc(fmtDate(fDate))} to ${esc(fmtDate(tDate))})</span>
        <span>Present: ${gP} | Absent: ${gA} | UMC: ${gU} | Extra: ${gE} | Consumed: ${gC}</span>
      </div>
    `;
    setOk(`Loaded ${shifts.length} shifts (memoStates + answerBooks).`);
  }

  function exportExcel() {
    if (!lastShifts.length || typeof window.XLSX === "undefined") return;
    const aoa = [["Exam Date", "Shift", "Paper Code", "Course", "Subject", "Total", "Present", "Absent", "UMC", "Extra", "Consumed", "Extra Sheet Rolls"]];
    let gT = 0, gP = 0, gA = 0, gU = 0, gE = 0, gC = 0;

    lastShifts.forEach((sh) => {
      const rolls = sh.extraRolls?.length ? sh.extraRolls.join(", ") : "None";
      (sh.codes || []).forEach((c) => {
        aoa.push([fmtDate(sh.date), sh.shift, c.code, c.course, c.subject, c.total, c.present, c.absent, c.umc, c.extra, c.consumed, rolls]);
      });
      const sTot = (sh.present || 0) + (sh.absent || 0);
      aoa.push([fmtDate(sh.date), `${sh.shift} Total`, "", "", "", sTot, sh.present, sh.absent, sh.umc, sh.extra, sh.consumed, rolls]);
      gT += sTot; gP += sh.present || 0; gA += sh.absent || 0; gU += sh.umc || 0; gE += sh.extra || 0; gC += sh.consumed || 0;
    });

    aoa.push(["GRAND TOTAL", "", "", "", "", gT, gP, gA, gU, gE, gC, ""]);
    const wb = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(aoa), "Answer_Sheet_Record");
    window.XLSX.writeFile(wb, `Answer_Sheet_Record_${fromEl.value}_to_${toEl.value}.xlsx`);
  }

  fromEl.addEventListener("change", saveRangeLocal);
  toEl.addEventListener("change", saveRangeLocal);
  shiftEl.addEventListener("change", saveRangeLocal);
  container.querySelector("#ansGenBtn").addEventListener("click", generateRecord);
  container.querySelector("#ansExcelBtn").addEventListener("click", exportExcel);
  container.querySelector("#ansPrintBtn").addEventListener("click", () => {
    if (!lastShifts.length) return setErr("Pehle Generate Record par click karein.");
    const w = window.open("", "_blank");
    w.document.write(`<!DOCTYPE html><html><head><title>Answer Sheet Record</title><style>
      @page{size:A4 landscape;margin:8mm;}body{font-family:Arial,sans-serif;color:#000;}
      .ans-card{border:1.5px solid #000;padding:10px;margin-bottom:10px;}
      table{width:100%;border-collapse:collapse;font-size:11.5px;}th,td{border:1px solid #000;padding:4px 6px;}
    </style></head><body>${areaEl.innerHTML}<script>setTimeout(()=>window.print(),300)<\/script></body></html>`);
    w.document.close();
  });

  restoreRangeLocal();
  generateRecord().catch(() => {});

  return () => {};
}

export const mountAnswerSheetRecord = mountAnswerSheetModule;
export const mountAnswerSheetsModule = mountAnswerSheetModule;
export const mountAnswersheetsModule = mountAnswerSheetModule;
export const mountAnswersheetModule = mountAnswerSheetModule;
export const mountAnswerSheetBoard = mountAnswerSheetModule;
export const mountAnswerSheetUI = mountAnswerSheetModule;
export const mountAnswerSheetStudio = mountAnswerSheetModule;
export const mountAnswerSheet = mountAnswerSheetModule;
export const initAnswerSheet = mountAnswerSheetModule;
export const renderAnswerSheet = mountAnswerSheetModule;
export default mountAnswerSheetModule;
