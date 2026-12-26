import { ref, get, set, onValue } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { rtdb } from "../config/firebase-config.js";
import {
  getMyCentreCode,
  getMyUsername,
  subscribeCenterSection,
  normDateISO,
  normShift,
  cleanCode,
  isTruthy,
  makeFrameKey,
  normUser
} from "../services/center-db.service.js";
import { loadExamDayStudents, loadSavedSeatingState } from "../services/seating.service.js";
import { saveFrameModuleLock } from "../services/master-control.service.js";

function esc(v) {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtDate(iso) {
  const p = String(iso || "").split("-");
  return p.length === 3 && p[0].length === 4 ? `${p[2]}-${p[1]}-${p[0]}` : iso || "";
}

function numberToWords(num) {
  const n = Math.max(0, parseInt(num, 10) || 0);
  if (n === 0) return "Zero";
  const ones = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
  const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
  if (n < 20) return ones[n];
  if (n < 100) return tens[Math.floor(n / 10)] + (n % 10 ? " " + ones[n % 10] : "");
  if (n < 1000) return ones[Math.floor(n / 100)] + " Hundred" + (n % 100 ? " " + numberToWords(n % 100) : "");
  if (n < 100000) return numberToWords(Math.floor(n / 1000)) + " Thousand" + (n % 1000 ? " " + numberToWords(n % 1000) : "");
  return String(n);
}

function parseRollList(val) {
  if (Array.isArray(val)) return val.map((x) => String(x || "").trim()).filter(Boolean);
  if (typeof val === "string") return val.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
  return [];
}

function extractMemoLock(raw, dateStr, shiftStr) {
  if (!raw || typeof raw !== "object") return false;
  const targetDate = normDateISO(dateStr);
  const targetShift = normShift(shiftStr).toLowerCase();
  const fk = `${targetDate}_${targetShift}`;

  const entry = Object.entries(raw).find(
    ([k]) => String(k).trim().toLowerCase() === fk
  )?.[1];

  let frameLocked = null;
  if (entry && typeof entry === "object") {
    if (entry.memo && typeof entry.memo === "object") {
      frameLocked = entry.memo.locked === true || isTruthy(entry.memo.locked);
    } else if (entry.memo !== undefined) {
      frameLocked = entry.memo === true || isTruthy(entry.memo);
    }
  }

  const legacyLocked = Object.values(raw).some((item) => {
    if (!item || typeof item !== "object") return false;
    const mod = String(item.ModuleKey ?? item.moduleKey ?? "").trim().toLowerCase();
    const dt = normDateISO(item.Date ?? item.date ?? "");
    const sh = String(item.Shift ?? item.shift ?? "").trim().toLowerCase();
    const flag = item.IsLocked ?? item.isLocked ?? item.locked;
    return mod === "memo" && dt === targetDate && sh === targetShift && (flag === true || isTruthy(flag));
  });

  return Boolean(frameLocked === true || legacyLocked);
}

function normalizeMemoRecord(key, raw) {
  if (!raw || typeof raw !== "object") return null;
  const dt = normDateISO(raw.date ?? raw.Date ?? raw.examDate ?? "");
  const sh = normShift(raw.shift ?? raw.Shift ?? "Morning");
  const fk = dt ? makeFrameKey(dt, sh) : String(key || "");
  const items = Array.isArray(raw.items)
    ? raw.items
    : raw.items && typeof raw.items === "object"
      ? Object.values(raw.items)
      : [];

  return {
    _key: String(key || fk),
    _frameKey: fk.toLowerCase(),
    username: raw.username ?? raw.Username ?? "",
    date: dt,
    shift: sh,
    total: Number(raw.total ?? raw.Total ?? items.length ?? 0) || 0,
    presentCount: Number(raw.presentCount ?? raw.Present ?? 0) || 0,
    absentCount: Number(raw.absentCount ?? raw.Absent ?? 0) || 0,
    strayCount: Number(raw.strayCount ?? raw.Stray ?? 0) || 0,
    umcCount: Number(raw.umcCount ?? raw.UMC ?? 0) || 0,
    extraCopiesTotal: Number(raw.extraCopiesTotal ?? raw.extraCopies ?? 0) || 0,
    absentRolls: parseRollList(raw.absentRolls ?? raw.AbsentRolls ?? raw.absent),
    strayRolls: parseRollList(raw.strayRolls ?? raw.StrayRolls ?? raw.stray),
    umcRolls: parseRollList(raw.umcRolls ?? raw.UMCRolls ?? raw.umc),
    codeLocks: raw.codeLocks && typeof raw.codeLocks === "object" ? raw.codeLocks : {},
    items,
    updatedAt: raw.updatedAt ?? raw.UpdatedAt ?? ""
  };
}

export function mountMemoBoard(container, { username, frame, onCounts }) {
  let activeDate = normDateISO(frame?.date) || new Date().toISOString().slice(0, 10);
  let activeShift = normShift(frame?.shift || "Morning");
  let isLocked = false;
  let lastLocksRaw = null;
  let loadSeq = 0;

  let dayStudents = [];
  let seatingRecords = [];
  let rosterRows = [];
  let selectedQpid = "ALL";
  let codeLocksMap = {};
  let savedCodesSet = new Set();
  let memoHistory = [];
  let activeSavedMemo = null;

  let unsubLocks = null;
  let unsubMemos = null;
  let unsubFrame = null;
  let destroyed = false;

  const userKey = normUser(username || getMyUsername() || "default");
  const placeStorageKey = `mdu_exam_place_${userKey}`;
  const profNameKey = `mdu_proforma_name_${userKey}`;
  const profMobKey = `mdu_proforma_mob_${userKey}`;

  container.innerHTML = `
    <style>
      .memo-chk { width: 17px; height: 17px; cursor: pointer; }
      .memo-row-abs { background: #fef2f2; }
      .memo-row-umc { background: #fffbeb; }
      .memo-row-stray { background: #eff6ff; }
      .memo-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 8px; margin: 10px 0; }
      .memo-code-card { border: 2px solid #0dcaf0; background: #e2f0fb; border-radius: 6px; padding: 8px 10px; display: flex; justify-content: space-between; align-items: center; gap: 8px; }
      .memo-code-card.locked { border-color: #dc3545; background: #f8d7da; }
      .memo-table-wrap { max-height: 410px; overflow: auto; border: 1px solid #cbd5e1; border-radius: 8px; background: #fff; }
      .memo-table-wrap th { position: sticky; top: 0; background: #1e293b; color: #fff; z-index: 2; }
      .memo-preview-wrap { margin-top: 14px; }
      .memo-sheet { width: 100%; max-width: 210mm; margin: 0 auto 16px auto; border: 1.5px solid #000; padding: 14px 20px; background: #fff; color: #000; font-family: "Times New Roman", Times, serif; position: relative; overflow: hidden; }
      .memo-watermark { position: absolute; top: 48%; left: 50%; transform: translate(-50%, -50%) rotate(-32deg); font-size: 120px; font-weight: 900; color: rgba(0, 0, 0, 0.11); letter-spacing: 16px; pointer-events: none; user-select: none; }
      .memo-sheet table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
      .memo-sheet th, .memo-sheet td { border: 1px solid #000; padding: 4px 6px; }
    </style>

    <div class="subbox row" style="justify-content:space-between;">
      <div class="row">
        <h3 style="margin:0;">3. Live Memo &amp; Absentee</h3>
        <span id="memoFrameBadge" class="badge badge-base">${esc(fmtDate(activeDate))} (${esc(activeShift)})</span>
        <span id="memoLockBadge" class="badge badge-base">Unlocked</span>
        <span id="memoSaveBadge" class="badge badge-base">No Data Loaded</span>
      </div>
      <div class="row">
        <input id="memoDateInput" type="date" value="${esc(activeDate)}" />
        <select id="memoShiftInput">
          <option value="Morning" ${activeShift === "Morning" ? "selected" : ""}>Morning</option>
          <option value="Evening" ${activeShift === "Evening" ? "selected" : ""}>Evening</option>
        </select>
        <button type="button" id="memoLoadBtn" class="secondary">Load Data</button>
        <button type="button" id="memoSaveAllBtn">Save All Memos</button>
        <button type="button" id="memoLockBtn" class="warn">Lock Memo</button>
      </div>
    </div>

    <div id="memoErr" class="err"></div>
    <div id="memoOk" class="ok"></div>

    <div id="memoExistingBanner" class="subbox row hidden" style="justify-content:space-between;background:#e0f2fe;border-color:#0284c7;">
      <span id="memoExistingText" class="small fw-bold">Saved Memo loaded from RTDB.</span>
      <button type="button" id="memoResetBtn" class="warn">Reset All to Present (Clear)</button>
    </div>

    <div class="subbox">
      <div class="row" style="margin-bottom:8px;">
        <select id="memoCodeFilter" style="min-width:200px;"><option value="ALL">All Paper Codes (Batch)</option></select>
        <input id="memoPlaceInput" placeholder="Place / Station (e.g. Sampla)" style="width:165px;" />
        <input id="memoOfficerName" placeholder="Proforma: Centre Supdt. / Clerk Name" style="flex:1;min-width:200px;" />
        <input id="memoOfficerMob" placeholder="Proforma: Mobile No." style="width:165px;" />
      </div>
      <div id="memoLiveCounts" class="row" style="justify-content:space-between;"></div>
      <div id="memoCodeCards" class="memo-cards"></div>
    </div>

    <div class="memo-table-wrap" id="memoTableWrap">
      <div style="padding:14px;color:#64748b;">Loading students...</div>
    </div>

    <div class="row" style="justify-content:center;margin:14px 0;">
      <button type="button" id="memoPrintBothBtn">Print Official Memos + Proforma</button>
      <button type="button" id="memoPrintProfBtn" class="secondary">Print Proforma Only</button>
      <button type="button" id="memoExcelProfBtn" class="ghost">Download Proforma Excel (.xlsx)</button>
    </div>

    <div class="memo-preview-wrap" id="memoPreviewArea"></div>

    <div class="subbox" style="margin-top:14px;">
      <strong style="display:block;margin-bottom:6px;">Saved Memos History (Old &amp; Current Dates)</strong>
      <div id="memoHistoryBox"><small>Loading saved memos...</small></div>
    </div>
  `;

  const setErr = (m) => { container.querySelector("#memoErr").textContent = m || ""; if (m) container.querySelector("#memoOk").textContent = ""; };
  const setOk = (m) => { container.querySelector("#memoOk").textContent = m || ""; if (m) container.querySelector("#memoErr").textContent = ""; };

  const dateEl = container.querySelector("#memoDateInput");
  const shiftEl = container.querySelector("#memoShiftInput");
  const placeEl = container.querySelector("#memoPlaceInput");
  const offNameEl = container.querySelector("#memoOfficerName");
  const offMobEl = container.querySelector("#memoOfficerMob");

  try {
    placeEl.value = localStorage.getItem(placeStorageKey) || "Sampla";
    offNameEl.value = localStorage.getItem(profNameKey) || "";
    offMobEl.value = localStorage.getItem(profMobKey) || "";
  } catch (_) {}

  function persistMeta() {
    try {
      localStorage.setItem(placeStorageKey, (placeEl.value || "Sampla").trim());
      localStorage.setItem(profNameKey, (offNameEl.value || "").trim());
      localStorage.setItem(profMobKey, (offMobEl.value || "").trim());
    } catch (_) {}
    renderPreview();
  }

  function applyLockUI() {
    const b = container.querySelector("#memoLockBadge");
    b.className = isLocked ? "badge badge-ov" : "badge badge-base";
    b.textContent = isLocked ? "Locked" : "Unlocked";
    container.querySelector("#memoLockBtn").textContent = isLocked ? "Unlock Memo" : "Lock Memo";
    container.querySelector("#memoSaveAllBtn").disabled = isLocked;
    const anyCodeLocked = isLocked || Object.values(codeLocksMap).some(Boolean);
    container.querySelector("#memoResetBtn").disabled = anyCodeLocked;
    container.querySelectorAll(".memo-chk, .memo-extra-inp, .memo-save-code, .memo-lock-code").forEach((el) => {
      if (el.classList.contains("memo-lock-code")) el.disabled = isLocked;
      else el.disabled = true;
    });
    renderCodeCards();
    renderTable();
  }

  function buildBaseRoster(students, seating) {
    const metaMap = new Map();
    students.forEach((s) => metaMap.set(`${s.roll}__${cleanCode(s.code)}`, s));
    const list = seating.length
      ? [...seating].sort(
          (a, b) =>
            String(a.room).localeCompare(String(b.room), undefined, { numeric: true }) ||
            (Number(a.row) || 1) - (Number(b.row) || 1) ||
            (Number(a.bench) || 1) - (Number(b.bench) || 1)
        )
      : students;

    return list.map((r, idx) => {
      const code = cleanCode(r.code);
      const st = metaMap.get(`${r.roll}__${code}`) || {};
      return {
        idx,
        roll: String(r.roll).trim(),
        name: String(st.name || r.name || "").trim(),
        code,
        course: String(r.course || st.course || "BACHELOR OF ARTS").trim(),
        sem: String(r.sem || st.sem || "").trim(),
        subject: String(r.subject || st.subject || "").trim(),
        room: String(r.room || "-").trim(),
        present: true,
        absent: false,
        stray: false,
        umc: false,
        extraSheet: false
      };
    });
  }

  function applySavedMemo(rec) {
    activeSavedMemo = rec || null;
    codeLocksMap = rec?.codeLocks ? { ...rec.codeLocks } : {};
    savedCodesSet = new Set();
    if (!rec) return;

    const byRollCode = new Map();
    (rec.items || []).forEach((it) => {
      if (!it) return;
      const c = cleanCode(it.code || it.paperCode);
      const r = String(it.roll || "").trim();
      if (c) savedCodesSet.add(c);
      byRollCode.set(`${r}__${c}`, it);
    });

    const absSet = new Set(rec.absentRolls || []);
    const straySet = new Set(rec.strayRolls || []);
    const umcSet = new Set(rec.umcRolls || []);

    rosterRows.forEach((row) => {
      const hit = byRollCode.get(`${row.roll}__${row.code}`);
      if (hit) {
        const isAbs = Boolean(hit.absent) || hit.present === false;
        row.absent = isAbs;
        row.present = !isAbs;
        row.stray = Boolean(hit.stray);
        row.umc = Boolean(hit.umc);
        row.extraSheet = !isAbs && row.umc && Boolean(hit.extraSheet);
      } else if (absSet.size || straySet.size || umcSet.size) {
        const isAbs = absSet.has(row.roll);
        row.absent = isAbs;
        row.present = !isAbs;
        row.stray = straySet.has(row.roll);
        row.umc = umcSet.has(row.roll);
        row.extraSheet = !isAbs && row.umc;
      }
    });
  }

  function computeStats(rows = rosterRows) {
    const total = rows.length;
    const absent = rows.filter((r) => r.absent).length;
    const present = total - absent;
    const stray = rows.filter((r) => r.stray).length;
    const umc = rows.filter((r) => r.umc).length;
    const extraSheet = rows.filter((r) => r.present && r.umc && r.extraSheet).length;
    return { total, present, absent, stray, umc, extraSheet, consumed: present + extraSheet };
  }

  function renderCounts() {
    const st = computeStats(rosterRows);
    container.querySelector("#memoLiveCounts").innerHTML = `
      <span class="badge badge-base">Total: ${st.total}</span>
      <span class="badge badge-base">Present (Base): ${st.present}</span>
      <span class="badge badge-ov">Absent: ${st.absent}</span>
      <span class="badge badge-base">Stray: ${st.stray}</span>
      <span class="badge badge-ov">UMC: ${st.umc}</span>
      <span class="badge badge-base">Extra Sheet (UMC): ${st.extraSheet} (Consumed: ${st.consumed})</span>
    `;
    const banner = container.querySelector("#memoExistingBanner");
    if (activeSavedMemo || savedCodesSet.size > 0) {
      banner.classList.remove("hidden");
      container.querySelector("#memoExistingText").textContent =
        `Saved Memo loaded for ${fmtDate(activeDate)} (${activeShift}) • QPIDs: ${savedCodesSet.size}`;
      container.querySelector("#memoSaveBadge").textContent = isLocked ? "Saved & Locked" : "Saved in RTDB";
    } else {
      banner.classList.add("hidden");
      container.querySelector("#memoSaveBadge").textContent = rosterRows.length ? "Loaded (Unsaved)" : "No Data";
    }
  }

  function renderCodeCards() {
    const codes = [...new Set(rosterRows.map((r) => r.code).filter(Boolean))].sort();
    const sel = container.querySelector("#memoCodeFilter");
    const prev = sel.value;
    sel.innerHTML = `<option value="ALL">All Paper Codes (Batch)</option>` +
      codes.map((c) => {
        const cnt = rosterRows.filter((r) => r.code === c).length;
        return `<option value="${esc(c)}">Paper Code: ${esc(c)} (${cnt})</option>`;
      }).join("");
    sel.value = codes.includes(prev) ? prev : (selectedQpid = "ALL");

    const box = container.querySelector("#memoCodeCards");
    if (!codes.length) { box.innerHTML = ""; return; }

    box.innerHTML = codes.map((code) => {
      const list = rosterRows.filter((r) => r.code === code);
      const abs = list.filter((r) => r.absent).length;
      const pres = list.length - abs;
      const locked = isLocked || codeLocksMap[code] === true;
      return `
        <div class="memo-code-card ${locked ? "locked" : ""}">
          <div>
            <b>QPID ${esc(code)}</b> ${savedCodesSet.has(code) ? '<span class="badge badge-base">Saved</span>' : ""}
            <div class="small">Tot: ${list.length} | P: ${pres} | A: ${abs}</div>
          </div>
          <div class="row">
            <button type="button" class="ghost memo-save-code" data-code="${esc(code)}" ${locked ? "disabled" : ""}>Save</button>
            <button type="button" class="warn memo-lock-code" data-code="${esc(code)}" ${isLocked ? "disabled" : ""}>${locked ? "Locked" : "Lock"}</button>
          </div>
        </div>
      `;
    }).join("");

    box.querySelectorAll(".memo-save-code").forEach((b) => b.addEventListener("click", () => saveMemoToRTDB(b.dataset.code)));
    box.querySelectorAll(".memo-lock-code").forEach((b) => b.addEventListener("click", async () => {
      const c = b.dataset.code;
      codeLocksMap[c] = !codeLocksMap[c];
      await saveMemoToRTDB(c, true);
      renderCodeCards();
      renderTable();
    }));
  }

  function renderTable() {
    renderCounts();
    const wrap = container.querySelector("#memoTableWrap");
    const rows = rosterRows.filter((r) => selectedQpid === "ALL" || r.code === selectedQpid);
    if (!rows.length) {
      wrap.innerHTML = `<div style="padding:14px;color:#64748b;">No student records for selected date/shift.</div>`;
      return;
    }

    wrap.innerHTML = `
      <table>
        <thead>
          <tr>
            <th>Roll Number</th><th>Paper Code</th><th>Student Name</th>
            <th style="text-align:center;">Attendance (Tick = Present)</th>
            <th style="text-align:center;">Stray Case</th>
            <th style="text-align:center;">UMC</th>
            <th style="text-align:center;">Extra Sheet (UMC)</th>
          </tr>
        </thead>
        <tbody>
          ${rows.map((r) => {
            const locked = isLocked || codeLocksMap[r.code] === true;
            const cls = r.umc ? "memo-row-umc" : r.absent ? "memo-row-abs" : r.stray ? "memo-row-stray" : "";
            return `
              <tr class="${cls}">
                <td><b>${esc(r.roll)}</b></td>
                <td><b>${esc(r.code)}</b></td>
                <td>${esc(r.name)}</td>
                <td style="text-align:center;">
                  <input type="checkbox" class="memo-chk memo-p" data-i="${r.idx}" ${r.present ? "checked" : ""} ${locked ? "disabled" : ""} />
                  <span class="badge ${r.present ? "badge-base" : "badge-ov"}">${r.present ? "Present" : "Absent"}</span>
                </td>
                <td style="text-align:center;"><input type="checkbox" class="memo-chk memo-s" data-i="${r.idx}" ${r.stray ? "checked" : ""} ${locked ? "disabled" : ""} /></td>
                <td style="text-align:center;"><input type="checkbox" class="memo-chk memo-u" data-i="${r.idx}" ${r.umc ? "checked" : ""} ${locked ? "disabled" : ""} /></td>
                <td style="text-align:center;"><input type="checkbox" class="memo-chk memo-e" data-i="${r.idx}" ${r.extraSheet ? "checked" : ""} ${locked || !r.umc || !r.present ? "disabled" : ""} /></td>
              </tr>
            `;
          }).join("")}
        </tbody>
      </table>
    `;

    wrap.querySelectorAll(".memo-p").forEach((c) => c.addEventListener("change", () => {
      const r = rosterRows[Number(c.dataset.i)];
      r.present = c.checked; r.absent = !c.checked;
      if (!r.present) r.extraSheet = false;
      renderCodeCards(); renderTable(); renderPreview();
    }));
    wrap.querySelectorAll(".memo-s").forEach((c) => c.addEventListener("change", () => {
      rosterRows[Number(c.dataset.i)].stray = c.checked;
      renderPreview();
    }));
    wrap.querySelectorAll(".memo-u").forEach((c) => c.addEventListener("change", () => {
      const r = rosterRows[Number(c.dataset.i)];
      r.umc = c.checked;
      if (!r.umc) r.extraSheet = false;
      renderTable(); renderPreview();
    }));
    wrap.querySelectorAll(".memo-e").forEach((c) => c.addEventListener("change", () => {
      rosterRows[Number(c.dataset.i)].extraSheet = c.checked;
      renderCounts();
    }));
  }

  function buildProformaHtml() {
    const prof = window.mduPortal?.getProfile?.() || {};
    const college = (prof.collegeName || "GOVT. COLLEGE SAMPLA").toUpperCase();
    const centre = prof.centreCode || "819";
    const officerName = (offNameEl.value || "").trim();
    const officerMob = (offMobEl.value || "").trim();
    const dispDate = fmtDate(activeDate);

    const codes = selectedQpid === "ALL" ? [...new Set(rosterRows.map((r) => r.code))] : [selectedQpid];
    const entries = codes.map((code) => {
      const list = rosterRows.filter((r) => r.code === code);
      const cls = `${list[0]?.course || "BACHELOR OF ARTS"} ${list[0]?.sem ? list[0].sem + " Sem" : ""}`.trim();
      const normal = list.filter((r) => r.present && !r.umc && !r.stray).length;
      const stray = list.filter((r) => r.stray).length;
      const total = normal + stray;
      return {
        cls,
        qpid: code,
        books: stray > 0 ? `${total} (${normal}+${stray} Stray)` : String(total)
      };
    });

    const minRows = Math.max(10, entries.length);
    const bodyRows = Array.from({ length: minRows }, (_, i) => {
      const e = entries[i];
      return `<tr>
        <td>${i + 1}.</td><td>${e ? esc(dispDate) : ""}</td>
        <td colspan="2">${e ? esc(e.cls) : ""}</td>
        <td>${e ? esc(centre) : ""}</td><td>${e ? esc(activeShift) : ""}</td>
        <td><b>${e ? esc(e.qpid) : ""}</b></td><td><b>${e ? esc(e.books) : ""}</b></td>
      </tr>`;
    }).join("");

    return `
      <div class="memo-sheet">
        <table>
          <thead>
            <tr><th colspan="8" style="font-size:16px;">PROFORMA</th></tr>
            <tr>
              <th colspan="3" style="text-align:left;">Name of Examination Centre :-<br>${esc(college)} (Centre ${esc(centre)})</th>
              <th colspan="5" style="text-align:left;">Name/Mobile No. of Centre Supdt. / Clerk: ${esc(officerName)}<br>Mob. No:- ${esc(officerMob)}</th>
            </tr>
            <tr>
              <th>Sr. No.</th><th>Date</th><th colspan="2">Class Name</th>
              <th>Centre No.</th><th>Morning/Evening</th><th>QPID</th><th>No. of Answer Books</th>
            </tr>
          </thead>
          <tbody>${bodyRows}</tbody>
        </table>
        <div style="text-align:right;margin-top:34px;font-weight:700;">Centre Superintendent</div>
      </div>
    `;
  }

  function buildMemosAndProformaHtml() {
    const prof = window.mduPortal?.getProfile?.() || {};
    const college = (prof.collegeName || "GOVT. COLLEGE SAMPLA").toUpperCase();
    const centre = prof.centreCode || "819";
    const station = (placeEl.value || "Sampla").trim();
    const dispDate = fmtDate(activeDate);
    const codes = selectedQpid === "ALL" ? [...new Set(rosterRows.map((r) => r.code))] : [selectedQpid];

    const sheet = (cls, subj, code, desp, abs, stray, isUmc) => `
      <div class="memo-sheet">
        ${isUmc ? '<div class="memo-watermark">UMC</div>' : ""}
        <div style="text-align:center;font-weight:700;font-size:18px;">MAHARSHI DAYANAND UNIVERSITY ROHTAK</div>
        <div style="text-align:center;font-weight:700;text-decoration:underline;margin:4px 0;">MEMO FOR SECRECY OFFICE</div>
        <div style="font-size:12px;margin-bottom:6px;">
          <b>Class:</b> ${esc(cls)} &nbsp;|&nbsp; <b>Subject:</b> ${esc(subj)} &nbsp;|&nbsp; <b>Paper:</b> <b>${esc(code)}</b><br>
          <b>Station:</b> ${esc(station)} &nbsp;|&nbsp; <b>Building:</b> ${esc(college)} &nbsp;|&nbsp; <b>Centre:</b> ${esc(centre)} &nbsp;|&nbsp; <b>Date:</b> ${esc(dispDate)} (${esc(activeShift)})
        </div>
        <div style="font-size:12.5px;margin-bottom:6px;"><b>Despatched:</b> ${esc(desp.map((x) => x.roll).join(", ") || "None")} (${desp.length} - ${numberToWords(desp.length)} Only)</div>
        <div style="font-size:12.5px;margin-bottom:6px;"><b>Absent:</b> ${esc(abs.map((x) => x.roll).join(", ") || "None")} (${abs.length} - ${numberToWords(abs.length)} Only)</div>
        <div style="font-size:12.5px;"><b>Stray:</b> ${esc(stray.map((x) => x.roll).join(", ") || "None")} (${stray.length} - ${numberToWords(stray.length)} Only)</div>
        <div style="text-align:right;margin-top:26px;font-weight:700;">(Signature of the Superintendent)</div>
      </div>
    `;

    let html = "";
    codes.forEach((code) => {
      const list = rosterRows.filter((r) => r.code === code);
      if (!list.length) return;
      const cls = `${list[0].course || "BACHELOR OF ARTS"} ${list[0].sem ? list[0].sem + " Sem" : ""}`.trim();
      const subj = list[0].subject || "-";
      const desp = list.filter((r) => r.present && !r.umc && !r.stray);
      const abs = list.filter((r) => r.absent && !r.stray);
      const stray = list.filter((r) => r.stray);
      const umc = list.filter((r) => r.umc);
      html += sheet(cls, subj, code, desp, abs, stray, false);
      if (umc.length) html += sheet(cls, subj, code, umc, [], [], true);
    });

    // Proforma is ALWAYS included for every shift (even single QPID)
    html += buildProformaHtml();
    return html;
  }

  function renderPreview() {
    container.querySelector("#memoPreviewArea").innerHTML = rosterRows.length ? buildMemosAndProformaHtml() : "";
  }

  function renderHistory() {
    const box = container.querySelector("#memoHistoryBox");
    if (!memoHistory.length) { box.innerHTML = `<small>No saved memos found.</small>`; return; }
    const sorted = [...memoHistory].sort((a, b) => String(b._key).localeCompare(String(a._key)));
    box.innerHTML = `<table><thead><tr><th>Frame</th><th>Date</th><th>Shift</th><th>Present</th><th>Absent</th><th>Stray</th><th>UMC</th><th>Action</th></tr></thead><tbody>${
      sorted.map((m, i) => `<tr><td><b>${esc(m._key)}</b></td><td>${esc(fmtDate(m.date))}</td><td>${esc(m.shift)}</td><td>${m.presentCount}</td><td>${m.absentCount}</td><td>${m.strayCount}</td><td>${m.umcCount}</td><td><button type="button" class="ghost memo-open" data-i="${i}">Open</button></td></tr>`).join("")
    }</tbody></table>`;
    box.querySelectorAll(".memo-open").forEach((b) => b.addEventListener("click", () => {
      const m = sorted[Number(b.dataset.i)];
      if (!m?.date) return;
      activeDate = normDateISO(m.date) || activeDate;
      activeShift = normShift(m.shift || "Morning");
      loadFrameData();
    }));
  }

  async function saveMemoToRTDB(targetCode = null, silent = false) {
    if (isLocked) return setErr("Memo locked hai.");
    if (targetCode && codeLocksMap[targetCode]) return setErr(`QPID ${targetCode} locked hai.`);
    const code = await getMyCentreCode();
    const fk = makeFrameKey(activeDate, activeShift);
    const st = computeStats(rosterRows);
    rosterRows.forEach((r) => { if (r.code) savedCodesSet.add(r.code); });

    const payload = {
      username: userKey,
      date: activeDate,
      shift: activeShift,
      total: st.total,
      presentCount: st.present,
      absentCount: st.absent,
      strayCount: st.stray,
      umcCount: st.umc,
      extraCopiesTotal: st.extraSheet,
      absentRolls: rosterRows.filter((r) => r.absent).map((r) => r.roll),
      strayRolls: rosterRows.filter((r) => r.stray).map((r) => r.roll),
      umcRolls: rosterRows.filter((r) => r.umc).map((r) => r.roll),
      codeLocks: codeLocksMap,
      items: rosterRows.map((r) => ({
        roll: r.roll, name: r.name, code: r.code, course: r.course, sem: r.sem,
        room: r.room, present: r.present, absent: r.absent, stray: r.stray, umc: r.umc, extraSheet: r.extraSheet
      })),
      updatedAt: new Date().toISOString()
    };

    await set(ref(rtdb, `centers/${code}/memos/${fk}`), payload);
    activeSavedMemo = normalizeMemoRecord(fk, payload);
    renderCounts();
    renderCodeCards();
    if (!silent) setOk(`Memo saved (${st.present} P, ${st.absent} A, ${st.stray} Stray, ${st.umc} UMC, ${st.extraSheet} Extra).`);
  }

  async function syncLocks() {
    if (lastLocksRaw) {
      isLocked = extractMemoLock(lastLocksRaw, activeDate, activeShift);
      applyLockUI();
    }
    try {
      const code = await getMyCentreCode();
      const snap = await get(ref(rtdb, `centers/${code}/locks`));
      if (destroyed) return;
      lastLocksRaw = snap.exists() ? snap.val() : null;
      isLocked = extractMemoLock(lastLocksRaw, activeDate, activeShift);
      applyLockUI();
    } catch (_) {}
  }

  async function loadFrameData() {
    const seq = ++loadSeq;
    dateEl.value = activeDate;
    shiftEl.value = activeShift;
    container.querySelector("#memoFrameBadge").textContent = `${fmtDate(activeDate)} (${activeShift})`;
    setErr("");

    try {
      const dayData = await loadExamDayStudents(activeDate, activeShift, username);
      if (destroyed || seq !== loadSeq) return;
      dayStudents = dayData.students || [];
      onCounts?.({ students: dayStudents.length });

      const lookup = { byRollCode: dayData.byRollCode, byCode: dayData.byCode };
      const saved = await loadSavedSeatingState(activeDate, activeShift, username, lookup);
      if (destroyed || seq !== loadSeq) return;
      seatingRecords = saved.records || [];

      rosterRows = buildBaseRoster(dayStudents, seatingRecords);
      const fk = makeFrameKey(activeDate, activeShift).toLowerCase();
      const matched = memoHistory.find((m) => m._frameKey === fk || String(m._key).toLowerCase() === fk);
      applySavedMemo(matched || null);

      await syncLocks();
      renderCodeCards();
      renderTable();
      renderPreview();
    } catch (e) {
      if (!destroyed && seq === loadSeq) setErr(e.message || "Failed to load memo data.");
    }
  }

  function openPrint(html, title) {
    const w = window.open("", "_blank");
    w.document.write(`<!DOCTYPE html><html><head><title>${esc(title)}</title><style>
      @page{size:A4 portrait;margin:6mm;}
      body{font-family:"Times New Roman",Times,serif;color:#000;margin:0;}
      .memo-sheet{border:1.5px solid #000;padding:12px 16px;page-break-after:always;position:relative;overflow:hidden;}
      .memo-sheet:last-child{page-break-after:auto;}
      .memo-watermark{position:absolute;top:48%;left:50%;transform:translate(-50%,-50%) rotate(-32deg);font-size:120px;font-weight:900;color:rgba(0,0,0,0.11);letter-spacing:16px;}
      table{width:100%;border-collapse:collapse;font-size:12px;}
      th,td{border:1px solid #000;padding:4px 6px;}
    </style></head><body>${html}<script>setTimeout(()=>window.print(),300)<\/script></body></html>`);
    w.document.close();
  }

  container.querySelector("#memoLoadBtn").addEventListener("click", () => {
    activeDate = normDateISO(dateEl.value) || activeDate;
    activeShift = normShift(shiftEl.value || activeShift);
    loadFrameData();
  });
  container.querySelector("#memoSaveAllBtn").addEventListener("click", () => saveMemoToRTDB(null, false));
  container.querySelector("#memoLockBtn").addEventListener("click", async () => {
    await saveFrameModuleLock(activeDate, activeShift, "memo", !isLocked, username);
    await syncLocks();
  });
  container.querySelector("#memoResetBtn").addEventListener("click", async () => {
    if (isLocked || Object.values(codeLocksMap).some(Boolean)) return setErr("Memo locked hai.");
    rosterRows.forEach((r) => { r.present = true; r.absent = false; r.stray = false; r.umc = false; r.extraSheet = false; });
    await saveMemoToRTDB(null, true);
    renderCodeCards(); renderTable(); renderPreview();
    setOk("All students reset to Present.");
  });
  container.querySelector("#memoCodeFilter").addEventListener("change", (e) => { selectedQpid = e.target.value; renderTable(); renderPreview(); });
  [placeEl, offNameEl, offMobEl].forEach((el) => el.addEventListener("change", persistMeta));
  container.querySelector("#memoPrintBothBtn").addEventListener("click", () => openPrint(buildMemosAndProformaHtml(), "Memos & Proforma"));
  container.querySelector("#memoPrintProfBtn").addEventListener("click", () => openPrint(buildProformaHtml(), "University Proforma"));
  container.querySelector("#memoExcelProfBtn").addEventListener("click", () => {
    if (typeof window.XLSX === "undefined" || !rosterRows.length) return;
    const prof = window.mduPortal?.getProfile?.() || {};
    const college = (prof.collegeName || "GOVT. COLLEGE SAMPLA").toUpperCase();
    const centre = prof.centreCode || "819";
    const dispDate = fmtDate(activeDate);
    const codes = [...new Set(rosterRows.map((r) => r.code))];
    const aoa = [
      ["PROFORMA"],
      [`Centre: ${college} (${centre})`, `Officer: ${offNameEl.value || ""}`, `Mob: ${offMobEl.value || ""}`],
      ["Sr. No.", "Date", "Class Name", "Centre No.", "Shift", "QPID", "No. of Answer Books"],
      ...codes.map((code, i) => {
        const list = rosterRows.filter((r) => r.code === code);
        const cls = `${list[0]?.course || ""} ${list[0]?.sem ? list[0].sem + " Sem" : ""}`.trim();
        const normal = list.filter((r) => r.present && !r.umc && !r.stray).length;
        const stray = list.filter((r) => r.stray).length;
        const total = normal + stray;
        return [i + 1, dispDate, cls, centre, activeShift, code, stray > 0 ? `${total} (${normal}+${stray} Stray)` : total];
      })
    ];
    const wb = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(aoa), "PROFORMA");
    window.XLSX.writeFile(wb, `University_Proforma_${dispDate}_${activeShift}.xlsx`);
  });

  unsubLocks = subscribeCenterSection("locks", (raw) => {
    if (destroyed) return;
    lastLocksRaw = raw;
    isLocked = extractMemoLock(raw, activeDate, activeShift);
    applyLockUI();
  });

  getMyCentreCode().then((code) => {
    if (destroyed || !code) return;
    unsubMemos = onValue(ref(rtdb, `centers/${code}/memos`), (snap) => {
      if (destroyed) return;
      const val = snap.exists() ? snap.val() : {};
      memoHistory = Object.entries(val || {}).map(([k, v]) => normalizeMemoRecord(k, v)).filter(Boolean);
      renderHistory();
      const fk = makeFrameKey(activeDate, activeShift).toLowerCase();
      const matched = memoHistory.find((m) => m._frameKey === fk || String(m._key).toLowerCase() === fk);
      if (matched && rosterRows.length) {
        applySavedMemo(matched);
        renderCodeCards(); renderTable(); renderPreview();
      }
    });
  });

  if (window.mduPortal?.onFrameChange) {
    unsubFrame = window.mduPortal.onFrameChange((next) => {
      if (next.view && next.view !== "memo") return;
      activeDate = normDateISO(next.date) || activeDate;
      activeShift = normShift(next.shift || activeShift);
      loadFrameData();
    });
  }

  loadFrameData();

  return () => {
    destroyed = true;
    [unsubLocks, unsubMemos, unsubFrame].forEach((fn) => fn?.());
  };
}
