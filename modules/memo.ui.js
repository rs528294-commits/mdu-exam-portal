import { ref, get, set, remove, onValue } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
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

function convertToWords(num) {
  const n = Math.max(0, parseInt(num, 10) || 0);
  if (n === 0) return "Zero";
  const ones = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
  const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
  if (n < 20) return ones[n];
  if (n < 100) return tens[Math.floor(n / 10)] + (n % 10 !== 0 ? " " + ones[n % 10] : "");
  if (n < 1000) return ones[Math.floor(n / 100)] + " Hundred" + (n % 100 !== 0 ? " " + convertToWords(n % 100) : "");
  if (n < 100000) return convertToWords(Math.floor(n / 1000)) + " Thousand" + (n % 1000 !== 0 ? " " + convertToWords(n % 1000) : "");
  return n.toString();
}

function parseRollList(val) {
  if (Array.isArray(val)) return val.map((x) => String(x || "").trim()).filter(Boolean);
  if (typeof val === "string") return val.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
  return [];
}

function normRollDigits(r) {
  return String(r ?? "").trim().replace(/^0+/, "");
}

function extractMemoLock(raw, dateStr, shiftStr) {
  if (!raw || typeof raw !== "object") return false;
  const targetDate = normDateISO(dateStr);
  const targetShift = normShift(shiftStr).toLowerCase();
  const fk = `${targetDate}_${targetShift}`;
  const fkAlt = `${targetDate}_${targetShift === "evening" ? "e" : "m"}`;

  const entry = Object.entries(raw).find(([k]) => {
    const kl = String(k).trim().toLowerCase();
    return kl === fk || kl === fkAlt;
  })?.[1];

  let frameLocked = null;
  if (entry && typeof entry === "object") {
    const memoNode = entry.memo ?? entry.Memo ?? entry.MEMO;
    if (memoNode && typeof memoNode === "object") {
      frameLocked = memoNode.locked === true || memoNode.isLocked === true || isTruthy(memoNode.locked ?? memoNode.isLocked);
    } else if (memoNode !== undefined) {
      frameLocked = memoNode === true || isTruthy(memoNode);
    }
  }

  if (frameLocked !== null) return Boolean(frameLocked);

  const legacyLocked = Object.values(raw).some((item) => {
    if (!item || typeof item !== "object") return false;
    const mod = String(item.ModuleKey ?? item.moduleKey ?? "").trim().toLowerCase();
    const dt = normDateISO(item.Date ?? item.date ?? "");
    const sh = String(item.Shift ?? item.shift ?? "").trim().toLowerCase();
    const flag = item.IsLocked ?? item.isLocked ?? item.locked;
    return mod === "memo" && dt === targetDate && sh === targetShift && (flag === true || isTruthy(flag));
  });

  return Boolean(legacyLocked);
}

function collectFlatMemoRowsForFrame(rawMemos, targetDate, targetShift) {
  if (!rawMemos || typeof rawMemos !== "object") return null;
  const fkLower = makeFrameKey(targetDate, targetShift).toLowerCase();

  // 1. Structured frame node: centers/{code}/memos/{date_shift}
  const directEntry = Object.entries(rawMemos).find(([k]) => String(k).trim().toLowerCase() === fkLower)?.[1];
  if (directEntry && typeof directEntry === "object" && (Array.isArray(directEntry.items) || Array.isArray(directEntry.absentRolls) || directEntry.codeLocks)) {
    return {
      kind: "structured",
      username: directEntry.username ?? directEntry.Username ?? "",
      date: targetDate,
      shift: targetShift,
      codeLocks: directEntry.codeLocks && typeof directEntry.codeLocks === "object" ? directEntry.codeLocks : {},
      absentRolls: parseRollList(directEntry.absentRolls ?? directEntry.AbsentRolls ?? directEntry.absent),
      strayRolls: parseRollList(directEntry.strayRolls ?? directEntry.StrayRolls ?? directEntry.stray),
      umcRolls: parseRollList(directEntry.umcRolls ?? directEntry.UMCRolls ?? directEntry.umc),
      items: Array.isArray(directEntry.items) ? directEntry.items : Object.values(directEntry.items || {}),
      updatedAt: directEntry.updatedAt ?? ""
    };
  }

  // 2. Flat legacy rows: memos_0, memos_1, ...
  const items = [];
  const absentRolls = [];
  const strayRolls = [];
  const umcRolls = [];
  let updatedAt = "";

  Object.values(rawMemos).forEach((row) => {
    if (!row || typeof row !== "object") return;
    const rDate = normDateISO(row["Exam Date"] ?? row.examDate ?? row.date ?? row.Date ?? "");
    const rShift = normShift(row.Shift ?? row.shift ?? "Morning");
    if (rDate !== targetDate || rShift.toLowerCase() !== targetShift.toLowerCase()) return;

    const code = cleanCode(row["Paper Code"] ?? row.paperCode ?? row.code ?? "");
    const roll = String(row["Roll Number"] ?? row.rollNumber ?? row.roll ?? "").trim();
    if (!roll) return;

    const attRaw = String(row.Attendance ?? row.attendance ?? row.status ?? "P").trim().toUpperCase();
    const isAbsent = attRaw === "A" || attRaw === "ABSENT";
    const isStray = isTruthy(row["Stray Case"] ?? row.strayCase ?? row.stray);
    const isUmc = isTruthy(row.UMC ?? row.umc);
    const extraSheet = !isAbsent && isUmc && isTruthy(row["Extra Sheet"] ?? row.extraSheet);

    items.push({
      roll,
      code,
      name: String(row["Student Name"] ?? row.studentName ?? row.name ?? "").trim(),
      course: String(row["Class / Course"] ?? row.course ?? "").trim(),
      subject: String(row["Subject Name"] ?? row.subject ?? "").trim(),
      present: !isAbsent,
      absent: isAbsent,
      stray: isStray,
      umc: isUmc,
      extraSheet
    });

    if (isAbsent) absentRolls.push(roll);
    if (isStray) strayRolls.push(roll);
    if (isUmc) umcRolls.push(roll);
    if (!updatedAt && (row["Updated At"] || row.updatedAt)) {
      updatedAt = String(row["Updated At"] || row.updatedAt);
    }
  });

  if (!items.length) return null;
  return {
    kind: "flat",
    username: userKeyFromRow(items),
    date: targetDate,
    shift: targetShift,
    codeLocks: {},
    absentRolls,
    strayRolls,
    umcRolls,
    items,
    updatedAt
  };
}

function userKeyFromRow() {
  return "pawan";
}

export function mountMemoBoard(container, { username, frame, onCounts }) {
  let activeDate = normDateISO(frame?.date) || new Date().toISOString().slice(0, 10);
  let activeShift = normShift(frame?.shift || "Morning");
  let isLocked = false;
  let lastLocksRaw = null;
  let rawMemosCache = {};
  let loadSeq = 0;

  let dayStudents = [];
  let seatingRecords = [];
  let rosterRows = [];
  let selectedQpid = "ALL";
  let codeLocksMap = {};
  let memoCopiesMap = {};
  let proformaCopies = 2;
  let savedCodesSet = new Set();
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
      .memo-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(270px, 1fr)); gap: 8px; margin: 10px 0; }
      .memo-code-card { border: 2px solid #0dcaf0; background: #e2f0fb; border-radius: 6px; padding: 8px 10px; display: flex; justify-content: space-between; align-items: center; gap: 8px; }
      .memo-code-card.locked { border-color: #dc3545; background: #f8d7da; }
      .memo-copy-input { width: 52px; padding: 2px 4px; text-align: center; font-weight: bold; }
      .memo-table-wrap { max-height: 390px; overflow: auto; border: 1px solid #cbd5e1; border-radius: 8px; background: #fff; }
      .memo-table-wrap th { position: sticky; top: 0; background: #1e293b; color: #fff; z-index: 2; }
      .memo-preview-wrap { margin-top: 14px; }
      .memo-official-page { width: 210mm; max-width: 100%; min-height: 270mm; margin: 12px auto; padding: 15px 25px; background: #fff !important; color: #000 !important; border: 1px solid #adb5bd; box-shadow: 0 2px 8px rgba(0,0,0,0.08); font-family: "Times New Roman", Times, serif; position: relative; overflow: hidden; box-sizing: border-box; }
      .memo-umc-wm { position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%) rotate(-32deg); font-size: 140px; font-weight: 900; color: rgba(0,0,0,0.12); letter-spacing: 18px; pointer-events: none; user-select: none; z-index: 0; white-space: nowrap; }
      .memo-meta-tbl { width: 100%; border-collapse: collapse; font-size: 13px; line-height: 2.2; margin-top: 8px; }
      .memo-meta-tbl td { padding: 0 3px; border: none; }
      .memo-ul { border-bottom: 1px solid #000; display: inline-block; width: 100%; font-weight: bold; text-align: center; }
      .memo-proforma-tbl { width: 100%; border-collapse: collapse; font-size: 13.5px; text-align: center; }
      .memo-proforma-tbl th, .memo-proforma-tbl td { border: 1.5px solid #000; padding: 5px 6px; }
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
        <button type="button" id="memoLockBtn" class="warn">Global Memo Lock</button>
      </div>
    </div>

    <div id="memoErr" class="err"></div>
    <div id="memoOk" class="ok"></div>

    <div id="memoExistingBanner" class="subbox row hidden" style="justify-content:space-between;background:#e0f2fe;border-color:#0284c7;">
      <span id="memoExistingText" class="small fw-bold">Saved Memo loaded from database.</span>
      <button type="button" id="memoResetBtn" class="warn">Reset All to Present (Clear)</button>
    </div>

    <div class="subbox">
      <div class="row" style="margin-bottom:8px;">
        <select id="memoCodeFilter" style="min-width:200px;"><option value="ALL">All Paper Codes (Batch)</option></select>
        <input id="memoPlaceInput" placeholder="Place / Station (e.g. Sampla)" style="width:165px;" />
        <input id="memoOfficerName" placeholder="Proforma: Centre Supdt. / Clerk Name" style="flex:1;min-width:220px;" />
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
      <label class="small fw-bold" style="display:inline-flex;align-items:center;gap:4px;">Proforma Copies:
        <input type="number" min="0" max="20" id="memoProfCopiesInput" class="memo-copy-input" value="2" />
      </label>
      <button type="button" id="memoWordProfBtn" class="ghost">Download Proforma Word (.doc)</button>
    </div>

    <div class="memo-preview-wrap" id="memoPreviewArea"></div>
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

  function getDefaultCopiesForCode(code) {
    const list = rosterRows.filter((r) => r.code === code);
    const despatchedCount = list.filter((r) => r.present && !r.umc && !r.stray).length + list.filter((r) => r.stray).length + list.filter((r) => r.umc).length;
    return despatchedCount === 0 ? 1 : 2;
  }

  function getMemoCopies(code) {
    if (memoCopiesMap[code] !== undefined && memoCopiesMap[code] !== null && memoCopiesMap[code] !== "") {
      const n = parseInt(memoCopiesMap[code], 10);
      return Number.isFinite(n) && n >= 0 ? n : getDefaultCopiesForCode(code);
    }
    return getDefaultCopiesForCode(code);
  }

  function persistMeta() {
    const cleanPlace = (placeEl.value || "").trim() || "Sampla";
    placeEl.value = cleanPlace;
    try {
      localStorage.setItem(placeStorageKey, cleanPlace);
      localStorage.setItem(profNameKey, (offNameEl.value || "").trim());
      localStorage.setItem(profMobKey, (offMobEl.value || "").trim());
    } catch (_) {}
    renderPreview();
  }

  function applyLockUI() {
    const b = container.querySelector("#memoLockBadge");
    b.className = isLocked ? "badge badge-ov" : "badge badge-base";
    b.textContent = isLocked ? "Locked" : "Unlocked";
    container.querySelector("#memoLockBtn").textContent = isLocked ? "Unlock Global Memo" : "Global Memo Lock";
    container.querySelector("#memoSaveAllBtn").disabled = isLocked;
    const anyCodeLocked = isLocked || Object.values(codeLocksMap).some(Boolean);
    container.querySelector("#memoResetBtn").disabled = anyCodeLocked;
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
    const byRollDigits = new Map();
    (rec.items || []).forEach((it) => {
      if (!it) return;
      const c = cleanCode(it.code || it.paperCode);
      const r = String(it.roll || "").trim();
      if (c) savedCodesSet.add(c);
      byRollCode.set(`${r}__${c}`, it);
      byRollDigits.set(`${normRollDigits(r)}__${c}`, it);
    });

    const absSet = new Set((rec.absentRolls || []).map(normRollDigits));
    const straySet = new Set((rec.strayRolls || []).map(normRollDigits));
    const umcSet = new Set((rec.umcRolls || []).map(normRollDigits));

    rosterRows.forEach((row) => {
      const rDigits = normRollDigits(row.roll);
      const hit =
        byRollCode.get(`${row.roll}__${row.code}`) ||
        byRollDigits.get(`${rDigits}__${row.code}`) ||
        null;

      if (hit) {
        const isAbs = Boolean(hit.absent) || hit.present === false;
        row.absent = isAbs;
        row.present = !isAbs;
        row.stray = Boolean(hit.stray);
        row.umc = Boolean(hit.umc);
        row.extraSheet = !isAbs && row.umc && Boolean(hit.extraSheet);
      } else if (absSet.size || straySet.size || umcSet.size) {
        const isAbs = absSet.has(rDigits);
        row.absent = isAbs;
        row.present = !isAbs;
        row.stray = straySet.has(rDigits);
        row.umc = umcSet.has(rDigits);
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
        `Saved Memo loaded for ${fmtDate(activeDate)} (${activeShift}) • Absent: ${st.absent} | UMC: ${st.umc} | Stray: ${st.stray}`;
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
      const copies = getMemoCopies(code);
      return `
        <div class="memo-code-card ${locked ? "locked" : ""}">
          <div>
            <b>QPID ${esc(code)}</b> ${savedCodesSet.has(code) ? '<span class="badge badge-base">Saved</span>' : ""}
            <div class="small">Tot: ${list.length} | P: ${pres} | A: ${abs}</div>
            <div class="small" style="margin-top:4px;">
              Copies: <input type="number" min="0" max="20" class="memo-copy-input" data-code="${esc(code)}" value="${copies}" />
            </div>
          </div>
          <div class="row">
            <button type="button" class="ghost memo-save-code" data-code="${esc(code)}" ${locked ? "disabled" : ""}>Save</button>
            <button type="button" class="warn memo-lock-code" data-code="${esc(code)}" ${isLocked ? "disabled" : ""}>${locked ? "Locked" : "Lock"}</button>
          </div>
        </div>
      `;
    }).join("");

    box.querySelectorAll(".memo-copy-input").forEach((inp) => inp.addEventListener("change", () => {
      const c = inp.dataset.code;
      const val = Math.max(0, Math.min(20, parseInt(inp.value, 10) || 0));
      inp.value = val;
      memoCopiesMap[c] = val;
      renderPreview();
    }));
    box.querySelectorAll(".memo-save-code").forEach((b) => b.addEventListener("click", () => saveMemoToRTDB(b.dataset.code)));
    box.querySelectorAll(".memo-lock-code").forEach((b) => b.addEventListener("click", async () => {
      const c = b.dataset.code;
      const nextCodeLock = !codeLocksMap[c];
      codeLocksMap[c] = nextCodeLock;
      try {
        const code = await getMyCentreCode();
        const fk = makeFrameKey(activeDate, activeShift);
        const safeCodeKey = c.replace(/[.#$/\[\]]/g, "_");
        await set(ref(rtdb, `centers/${code}/codeLocks/${fk}/${safeCodeKey}`), {
          locked: nextCodeLock,
          updatedBy: userKey,
          updatedAt: new Date().toISOString()
        });
      } catch (_) {}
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
      renderCodeCards(); renderPreview();
    }));
    wrap.querySelectorAll(".memo-u").forEach((c) => c.addEventListener("change", () => {
      const r = rosterRows[Number(c.dataset.i)];
      r.umc = c.checked;
      if (!r.umc) r.extraSheet = false;
      renderCodeCards(); renderTable(); renderPreview();
    }));
    wrap.querySelectorAll(".memo-e").forEach((c) => c.addEventListener("change", () => {
      rosterRows[Number(c.dataset.i)].extraSheet = c.checked;
      renderCounts();
    }));
  }

  function buildOfficialMemoPage(sampleClass, sampleSubject, currentCode, despatchedList, absenteeList, strayList, isUmcWatermark) {
    const prof = window.mduPortal?.getProfile?.() || {};
    const collegeName = (prof.collegeName || "GOVT. COLLEGE SAMPLA").toUpperCase();
    const centreCode = prof.centreCode || "819";
    const placeVal = (placeEl.value || "Sampla").trim();
    const dispDate = fmtDate(activeDate);

    return `
      <div class="memo-official-page">
        ${isUmcWatermark ? '<div class="memo-umc-wm">UMC</div>' : ""}
        <div style="position:relative;z-index:1;">
          <h3 style="text-align:center;font-weight:bold;margin:0;font-size:20px;">MAHARSHI DAYANAND UNIVERSITY ROHTAK</h3>
          <p style="text-align:center;font-weight:bold;margin:2px 0;font-size:11px;">(A State University established under Haryana Act No. 25 of 1975)<br>NAAC Accredited 'A+' Grade</p>
          <h5 style="text-align:center;font-weight:bold;margin:6px 0 2px 0;font-size:15px;text-decoration:underline;">MEMO FOR SECRECY OFFICE</h5>
          <p style="text-align:center;margin:0;font-size:10px;">(To be used for the examinations mentioned against Rule No. 27 of the Book of Instructions for Superintendents)</p>

          <div style="font-size:11px;margin-top:6px;line-height:1.25;">
            <b>Note: 1.</b> Superintendents are requested to send this memo slip to the Dy./Asstt. Registrar (Secrecy) packed inside THE PACKET ALONG WITH THE ANSWER-BOOKS.<br>
            <b>2.</b> Please see that the Memo should not be sent separately.
          </div>

          <table class="memo-meta-tbl">
            <tr>
              <td colspan="4"><span class="memo-ul">${esc(sampleClass)}</span></td>
              <td style="text-align:center;width:18%;">Examination/Subject</td>
              <td colspan="3"><span class="memo-ul">${esc(sampleSubject)}</span></td>
              <td style="text-align:right;width:6%;">Paper</td>
              <td style="width:12%;"><span class="memo-ul">${esc(currentCode)}</span></td>
            </tr>
            <tr>
              <td style="width:8%;">Station</td>
              <td colspan="3"><span class="memo-ul">${esc(placeVal)}</span></td>
              <td style="text-align:center;">Name of the Building</td>
              <td colspan="5"><span class="memo-ul" style="font-size:12px;">${esc(collegeName)}</span></td>
            </tr>
            <tr>
              <td>Centre No.</td>
              <td colspan="2"><span class="memo-ul">${esc(centreCode)}</span></td>
              <td style="text-align:right;width:8%;">Dated</td>
              <td colspan="6"><span class="memo-ul">${esc(dispDate)} (${esc(activeShift)})</span></td>
            </tr>
          </table>

          <div style="margin-top:14px;font-size:13px;">
            <div style="font-weight:bold;">Roll Nos. of the candidates whose Answer-books have been despatched :-</div>
            <div style="line-height:1.75;text-decoration:underline;text-decoration-style:dashed;min-height:105px;font-weight:bold;font-size:11pt;word-spacing:4px;letter-spacing:0.4px;">
              ${esc(despatchedList.map((s) => s.roll).join(", ") || "None")}
            </div>
          </div>

          <div style="margin-top:10px;font-size:13px;line-height:1.85;">
            <div>
              <span>Total No. of Answer-books despatched</span>
              <span style="display:inline-block;font-weight:bold;text-align:center;width:36%;border-bottom:1px solid #000;">${despatchedList.length} (${convertToWords(despatchedList.length)} Only)</span>
            </div>
            <div style="font-weight:bold;margin-top:6px;">Roll Nos. of Absentee:</div>
            <div style="line-height:1.65;font-weight:bold;min-height:28px;text-decoration:underline;text-decoration-style:dashed;font-size:11pt;word-spacing:4px;letter-spacing:0.4px;">
              ${esc(absenteeList.map((s) => s.roll).join(", ") || "None")}
            </div>
            <div style="margin-top:6px;">
              <span>Total No. of absentees:</span>
              <span style="display:inline-block;font-weight:bold;text-align:center;width:40%;border-bottom:1px solid #000;">${absenteeList.length} (${convertToWords(absenteeList.length)} Only)</span>
            </div>
            <div style="margin-top:6px;">
              <span>Roll Nos. of candidates whose Answer-books have been sent as stray</span>
              <span style="display:inline-block;font-weight:bold;text-align:center;min-width:25%;width:32%;border-bottom:1px solid #000;font-size:11pt;word-spacing:3px;">${esc(strayList.map((s) => s.roll).join(", ") || "None")}</span>
            </div>
            <div style="margin-top:6px;">
              <span>Total of Stray Answer-Books:</span>
              <span style="display:inline-block;font-weight:bold;text-align:center;width:40%;border-bottom:1px solid #000;">${strayList.length} (${convertToWords(strayList.length)} Only)</span>
            </div>
          </div>

          <div style="display:flex;justify-content:flex-end;margin-top:44px;padding-top:14px;">
            <span style="font-weight:bold;font-size:13px;">(Signature of the Superintendent)</span>
          </div>

          <div style="margin-top:18px;font-size:10px;line-height:1.25;border-top:1px solid #000;padding-top:4px;">
            <b>Note:</b> In case any mistake is found by the Secrecy Section for wrong entry, Rs.1/- per error will be deducted from the remuneration of the Superintendent.<br>
            Superintendents should satisfy themselves that the Roll Nos. mentioned here tally with those given on Answer-Books.
          </div>
        </div>
      </div>
    `;
  }

  function buildProformaHtml() {
    const prof = window.mduPortal?.getProfile?.() || {};
    const collegeName = (prof.collegeName || "GOVT. COLLEGE SAMPLA").toUpperCase();
    const centreCode = prof.centreCode || "819";
    const officerName = (offNameEl.value || "").trim();
    const officerMob = (offMobEl.value || "").trim();
    const dispDate = fmtDate(activeDate);

    const codes = selectedQpid === "ALL" ? [...new Set(rosterRows.map((r) => r.code))] : [selectedQpid];
    // Filter out codes with 0 Answer Books (all absent)
    const entries = codes
      .map((code) => {
        const list = rosterRows.filter((r) => r.code === code);
        const className = `${list[0]?.course || "BACHELOR OF ARTS"} ${list[0]?.sem ? list[0].sem + " Sem" : ""}`.trim();
        const normalCount = list.filter((r) => r.present && !r.umc && !r.stray).length;
        const strayCount = list.filter((r) => r.stray).length;
        const total = normalCount + strayCount;
        return {
          className,
          qpid: code,
          total,
          answerBooksDisplay: strayCount > 0 ? `${total} (${normalCount}+${strayCount} Stray)` : `${total}`
        };
      })
      .filter((entry) => entry.total > 0);

    const totalRows = Math.max(10, entries.length);
    const rowsHtml = Array.from({ length: totalRows }, (_, i) => {
      const item = entries[i] || null;
      return `
        <tr style="height:36px;">
          <td style="font-weight:bold;">${i + 1}.</td>
          <td style="font-weight:bold;">${item ? esc(dispDate) : ""}</td>
          <td colspan="2" style="font-weight:bold;padding:3px 6px;">${item ? esc(item.className) : ""}</td>
          <td style="font-weight:bold;">${item ? esc(centreCode) : ""}</td>
          <td style="font-weight:bold;">${item ? esc(activeShift) : ""}</td>
          <td style="font-weight:bold;">${item ? esc(item.qpid) : ""}</td>
          <td style="font-weight:bold;">${item ? esc(item.answerBooksDisplay) : ""}</td>
        </tr>
      `;
    }).join("");

    return `
      <div class="memo-official-page" style="padding:20px 25px;">
        <table class="memo-proforma-tbl">
          <thead>
            <tr>
              <th colspan="8" style="padding:8px;font-size:18px;font-weight:bold;letter-spacing:1px;">PROFORMA</th>
            </tr>
            <tr>
              <th colspan="3" style="padding:8px 10px;text-align:left;vertical-align:top;width:38%;line-height:1.4;">
                Name of Examination Centre :-<br>
                <span style="font-size:14px;">${esc(collegeName)} (Centre ${esc(centreCode)})</span>
              </th>
              <th colspan="5" style="padding:8px 10px;text-align:left;vertical-align:top;width:62%;line-height:1.5;">
                Name/Mobile No. of Centre Supdt. / Clerk: <span>${esc(officerName)}</span><br>
                <span style="display:inline-block;margin-left:110px;">Mob. No:- <span>${esc(officerMob)}</span></span>
              </th>
            </tr>
            <tr style="background:#f5f5f5;font-weight:bold;">
              <th style="width:7%;">Sr. No.</th>
              <th style="width:15%;">Date of Examination</th>
              <th colspan="2" style="width:28%;">Class Name</th>
              <th style="width:10%;">Centre No.</th>
              <th style="width:14%;">Morning/Evening</th>
              <th style="width:12%;">QPID</th>
              <th style="width:14%;">No. of Answer Books</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
        <div style="text-align:right;margin-top:65px;padding-right:15px;font-size:15px;font-weight:bold;">
          Centre Superintendent
        </div>
      </div>
    `;
  }

  function buildMemosAndProformaHtml() {
    const codes = selectedQpid === "ALL" ? [...new Set(rosterRows.map((r) => r.code))] : [selectedQpid];
    let htmlOut = "";

    codes.forEach((currentCode) => {
      const codeStudents = rosterRows.filter((s) => s.code === currentCode);
      if (!codeStudents.length) return;
      const sampleSubject = codeStudents[0].subject || "-";
      const sampleClass = `${codeStudents[0].course || "BACHELOR OF ARTS"} ${codeStudents[0].sem ? codeStudents[0].sem + " Sem" : ""}`.trim();
      const normalPresent = codeStudents.filter((s) => s.present && !s.umc && !s.stray);
      const absentees = codeStudents.filter((s) => s.absent && !s.stray);
      const strays = codeStudents.filter((s) => s.stray);
      const umcs = codeStudents.filter((s) => s.umc);

      const copies = getMemoCopies(currentCode);
      for (let cIdx = 0; cIdx < copies; cIdx++) {
        htmlOut += buildOfficialMemoPage(sampleClass, sampleSubject, currentCode, normalPresent, absentees, strays, false);
        if (umcs.length > 0) {
          htmlOut += buildOfficialMemoPage(sampleClass, sampleSubject, currentCode, umcs, [], [], true);
        }
      }
    });

    const pCopies = Math.max(0, Math.min(20, parseInt(proformaCopies, 10) || 0));
    for (let pIdx = 0; pIdx < pCopies; pIdx++) {
      htmlOut += buildProformaHtml();
    }
    return htmlOut;
  }

  function renderPreview() {
    container.querySelector("#memoPreviewArea").innerHTML = rosterRows.length ? buildMemosAndProformaHtml() : "";
  }

  async function saveMemoToRTDB(targetCode = null, silent = false) {
    if (isLocked) return setErr("Global Memo Lock active hai.");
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

    // Keep memoStates/{fk}/{code} and answerSheetLogs/{fk} in sync for Answer Sheet Record & Book Register
    const groupedByCode = {};
    rosterRows.forEach((r) => {
      const c = cleanCode(r.code) || "UNSPECIFIED";
      if (!groupedByCode[c]) groupedByCode[c] = {};
      groupedByCode[c][String(r.roll).trim()] = {
        status: r.absent ? "A" : "P",
        isStray: Boolean(r.stray),
        isUmc: Boolean(r.umc),
        hasExtraSheet: Boolean(r.present && r.umc && r.extraSheet),
        name: r.name || "",
        course: r.course || "",
        subject: r.subject || ""
      };
    });

    const syncWrites = Object.entries(groupedByCode).map(([c, studentsMap]) => {
      const safeCodeKey = c.replace(/[.#$/\[\]]/g, "_");
      return set(ref(rtdb, `centers/${code}/memoStates/${fk}/${safeCodeKey}`), {
        username: userKey,
        date: activeDate,
        shift: activeShift,
        paperCode: c,
        students: studentsMap,
        updatedAt: payload.updatedAt
      });
    });

    const extraRolls = rosterRows
      .filter((r) => r.present && r.umc && r.extraSheet)
      .map((r) => String(r.roll).trim())
      .filter(Boolean);

    syncWrites.push(
      set(ref(rtdb, `centers/${code}/answerSheetLogs/${fk}`), {
        username: userKey,
        date: activeDate,
        shift: activeShift,
        presentCount: st.present,
        extraSheetCount: st.extraSheet,
        totalConsumed: st.consumed,
        extraRolls: extraRolls.join(", "),
        updatedAt: payload.updatedAt
      })
    );

    await Promise.all(syncWrites);
    activeSavedMemo = payload;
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
      const matched = collectFlatMemoRowsForFrame(rawMemosCache, activeDate, activeShift);
      applySavedMemo(matched);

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
      @page{size:A4 portrait;margin:5mm;}
      body{font-family:"Times New Roman",Times,serif;color:#000;margin:0;padding:0;background:#fff;}
      .memo-official-page{width:210mm;min-height:282mm;padding:15px 25px;box-sizing:border-box;page-break-after:always;position:relative;overflow:hidden;border:none;}
      .memo-official-page:last-child{page-break-after:auto;}
      .memo-umc-wm{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%) rotate(-32deg);font-size:140px;font-weight:900;color:rgba(0,0,0,0.12);letter-spacing:18px;pointer-events:none;white-space:nowrap;}
      .memo-meta-tbl{width:100%;border-collapse:collapse;font-size:13px;line-height:2.2;margin-top:8px;}
      .memo-meta-tbl td{padding:0 3px;border:none;}
      .memo-ul{border-bottom:1px solid #000;display:inline-block;width:100%;font-weight:bold;text-align:center;}
      .memo-proforma-tbl{width:100%;border-collapse:collapse;font-size:13.5px;text-align:center;}
      .memo-proforma-tbl th,.memo-proforma-tbl td{border:1.5px solid #000;padding:5px 6px;}
    </style></head><body>${html}<script>setTimeout(()=>window.print(),300)<\/script></body></html>`);
    w.document.close();
  }

  function downloadProformaWord() {
    if (!rosterRows.length) return setErr("Pehle data load karein.");
    const dispDate = fmtDate(activeDate);
    const pCopies = Math.max(0, Math.min(20, parseInt(proformaCopies, 10) || 0));
    if (pCopies === 0) return setErr("Proforma Copies 0 set hai.");
    let proformaHtml = "";
    for (let pIdx = 0; pIdx < pCopies; pIdx++) proformaHtml += buildProformaHtml();
    const docContent = `<!DOCTYPE html>
<html xmlns:o="urn:schemas-microsoft-com:office:office"
      xmlns:w="urn:schemas-microsoft-com:office:word"
      xmlns="http://www.w3.org/TR/REC-html40">
<head>
  <meta charset="utf-8" />
  <title>University Proforma - ${esc(dispDate)} (${esc(activeShift)})</title>
  <style>
    @page { size: A4 portrait; margin: 12mm; }
    body { font-family: "Times New Roman", Times, serif; color: #000; background: #fff; margin: 0; padding: 0; }
    .memo-official-page { width: 100%; padding: 10px 15px; box-sizing: border-box; background: #fff; color: #000; }
    .memo-proforma-tbl { width: 100%; border-collapse: collapse; font-size: 13pt; text-align: center; }
    .memo-proforma-tbl th, .memo-proforma-tbl td { border: 1.5px solid #000; padding: 6px 6px; }
  </style>
</head>
<body>${proformaHtml}</body>
</html>`;
    const blob = new Blob(["\ufeff", docContent], { type: "application/msword" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `University_Proforma_${dispDate}_${activeShift}.doc`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setOk("Proforma Word file downloaded.");
  }

  container.querySelector("#memoLoadBtn").addEventListener("click", () => {
    activeDate = normDateISO(dateEl.value) || activeDate;
    activeShift = normShift(shiftEl.value || activeShift);
    loadFrameData();
  });
  container.querySelector("#memoSaveAllBtn").addEventListener("click", () => saveMemoToRTDB(null, false));
  container.querySelector("#memoLockBtn").addEventListener("click", async () => {
    const nextLocked = !isLocked;
    try {
      await saveFrameModuleLock(activeDate, activeShift, "memo", nextLocked, username);
      const code = await getMyCentreCode();
      const fk = makeFrameKey(activeDate, activeShift);
      await set(ref(rtdb, `centers/${code}/locks/${fk}/memo`), {
        locked: nextLocked,
        updatedBy: userKey,
        updatedAt: new Date().toISOString()
      });
      // Also clear any legacy flat locks entries matching this frame & module
      try {
        const snap = await get(ref(rtdb, `centers/${code}/locks`));
        if (snap?.exists()) {
          const val = snap.val() || {};
          const targetDate = normDateISO(activeDate);
          const targetShift = normShift(activeShift).toLowerCase();
          const delPromises = [];
          Object.entries(val).forEach(([k, item]) => {
            if (!item || typeof item !== "object") return;
            const mod = String(item.ModuleKey ?? item.moduleKey ?? "").trim().toLowerCase();
            const dt = normDateISO(item.Date ?? item.date ?? "");
            const sh = String(item.Shift ?? item.shift ?? "").trim().toLowerCase();
            if (mod === "memo" && dt === targetDate && sh === targetShift) {
              delPromises.push(remove(ref(rtdb, `centers/${code}/locks/${k}`)));
            }
          });
          if (delPromises.length) await Promise.all(delPromises);
        }
      } catch (_) {}
      isLocked = nextLocked;
      applyLockUI();
      await syncLocks();
      setOk(nextLocked ? "Global Memo locked." : "Global Memo unlocked.");
    } catch (e) {
      setErr(e?.message || "Lock/Unlock update failed.");
    }
  });
  container.querySelector("#memoResetBtn").addEventListener("click", async () => {
    if (isLocked || Object.values(codeLocksMap).some(Boolean)) return setErr("Memo locked hai.");
    rosterRows.forEach((r) => { r.present = true; r.absent = false; r.stray = false; r.umc = false; r.extraSheet = false; });

    try {
      const code = await getMyCentreCode();
      const fk = makeFrameKey(activeDate, activeShift);
      await Promise.all([
        remove(ref(rtdb, `centers/${code}/memos/${fk}`)),
        remove(ref(rtdb, `centers/${code}/memoStates/${fk}`)),
        remove(ref(rtdb, `centers/${code}/answerSheetLogs/${fk}`))
      ]);
      activeSavedMemo = null;
      savedCodesSet.clear();
      codeLocksMap = {};
      renderCodeCards();
      renderTable();
      renderPreview();
      setOk("Memo cleared from database (unsaved state).");
    } catch (e) {
      setErr(e?.message || "Memo clear nahi ho paya.");
    }
  });
  container.querySelector("#memoCodeFilter").addEventListener("change", (e) => { selectedQpid = e.target.value; renderTable(); renderPreview(); });
  [placeEl, offNameEl, offMobEl].forEach((el) => el.addEventListener("change", persistMeta));
  container.querySelector("#memoPrintBothBtn").addEventListener("click", () => openPrint(buildMemosAndProformaHtml(), "Memos & Proforma"));
  const profCopiesEl = container.querySelector("#memoProfCopiesInput");
  profCopiesEl.addEventListener("change", () => {
    const val = Math.max(0, Math.min(20, parseInt(profCopiesEl.value, 10) || 0));
    profCopiesEl.value = val;
    proformaCopies = val;
    renderPreview();
  });
  container.querySelector("#memoPrintProfBtn").addEventListener("click", () => {
    const pCopies = Math.max(0, Math.min(20, parseInt(proformaCopies, 10) || 0));
    if (pCopies === 0) return setErr("Proforma Copies 0 set hai.");
    let htmlOut = "";
    for (let pIdx = 0; pIdx < pCopies; pIdx++) htmlOut += buildProformaHtml();
    openPrint(htmlOut, "University Proforma");
  });
  container.querySelector("#memoWordProfBtn").addEventListener("click", downloadProformaWord);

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
      rawMemosCache = snap.exists() ? (snap.val() || {}) : {};
      if (rosterRows.length) {
        const matched = collectFlatMemoRowsForFrame(rawMemosCache, activeDate, activeShift);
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
