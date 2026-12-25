import {
  subscribeMemoShift,
  saveMemoCodeState,
  saveAllMemoCodesForShift,
  clearMemoShift,
  importLegacyMemoAndLocksFromWorkbook
} from "../services/memo.service.js";
import { loadExamDayStudents, normalizeDateISO } from "../services/seating.service.js";
import {
  subscribeFrameLocks,
  saveFrameModuleLock,
  subscribeFrameCodeLocks,
  saveFrameCodeLock,
  normalizeQpid
} from "../services/master-control.service.js";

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

function normRoll(r) {
  return String(r ?? "").trim().replace(/^0+/, "");
}

function isLockedFlag(entry) {
  if (entry === true || entry === 1) return true;
  if (!entry || typeof entry !== "object") return false;
  const v = entry.locked ?? entry.isLocked ?? entry.IsLocked;
  return v === true || v === 1 || String(v).toLowerCase() === "true" || String(v).toLowerCase() === "yes";
}

function findCodeLockEntry(codeLocks, code) {
  if (!codeLocks || typeof codeLocks !== "object") return undefined;
  const clean = normalizeQpid(code);
  if (codeLocks[clean] !== undefined) return codeLocks[clean];
  if (codeLocks[code] !== undefined) return codeLocks[code];
  const entry = Object.entries(codeLocks).find(([k]) => normalizeQpid(k) === clean);
  return entry ? entry[1] : undefined;
}

function numberToWords(num) {
  const n = parseInt(num, 10);
  if (Number.isNaN(n)) return "";
  if (n === 0) return "Zero";
  const ones = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
  const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
  if (n < 20) return ones[n];
  if (n < 100) return tens[Math.floor(n / 10)] + (n % 10 ? " " + ones[n % 10] : "");
  if (n < 1000) return ones[Math.floor(n / 100)] + " Hundred" + (n % 100 ? " " + numberToWords(n % 100) : "");
  if (n < 100000) return numberToWords(Math.floor(n / 1000)) + " Thousand" + (n % 1000 ? " " + numberToWords(n % 1000) : "");
  return String(n);
}

export function mountMemoBoard(container, { username, frame, onCounts }) {
  let activeDate = normalizeDateISO(frame?.date) || new Date().toISOString().slice(0, 10);
  let activeShift = frame?.shift || "Morning";

  let dayData = { strength: {}, students: [] };
  let statusMap = {};
  let strayMap = {};
  let umcMap = {};
  let extraMap = {};
  let savedCodes = new Set();
  let frameLocks = {};
  let codeLocks = {};
  let filterCode = "ALL";
  let pendingWorkbook = null;

  let unsubMemo = null;
  let unsubLocks = null;
  let unsubCodeLocks = null;
  let unsubFrame = null;
  let destroyed = false;

  const metaKey = (k) => `mdu_memo_${k}_${String(username || "default").toLowerCase()}`;

  container.innerHTML = `
    <style>
      .memo-cards-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 10px; margin-bottom: 10px; }
      .memo-code-card { margin: 0 !important; display: flex; flex-direction: column; gap: 6px; }
      .memo-code-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
      .memo-code-stats { font-size: 12px; color: #334155; white-space: nowrap; }
      .memo-code-actions { display: flex; gap: 6px; align-items: center; flex-wrap: nowrap; }
      .memo-code-actions button { white-space: nowrap; flex: 1; }
      .memo-table { width: 100%; border-collapse: collapse; table-layout: fixed; margin: 0; }
      .memo-table th, .memo-table td { padding: 7px 8px; vertical-align: middle; overflow: hidden; text-overflow: ellipsis; }
      .memo-table th.chk-col, .memo-table td.chk-col { text-align: center; width: 92px; }
      .memo-table input[type="checkbox"] { width: 16px; height: 16px; margin: 0; cursor: pointer; }
    </style>

    <div class="subbox">
      <div class="row" style="justify-content:space-between;">
        <div class="row">
          <h3 style="margin:0;">Live Memo &amp; Absentee Board</h3>
          <span id="memoBadge" class="badge badge-base">No Data</span>
          <span id="memoFrameChip" class="badge badge-base">${esc(fmtDate(activeDate))} (${esc(activeShift)})</span>
        </div>
        <div class="row">
          <button type="button" id="memoSaveAllBtn">Save All Memos</button>
          <button type="button" id="memoGlobalLockBtn" class="warn">Global Memo Lock</button>
        </div>
      </div>
    </div>

    <div class="subbox row" style="justify-content:space-between;">
      <div class="row">
        <label class="small fw-bold">Legacy Excel Backfill (.xlsx):
          <input type="file" id="memoLegacyFile" accept=".xlsx,.xls" />
        </label>
        <button type="button" id="memoPreviewLegacyBtn" class="ghost">Preview Import</button>
        <button type="button" id="memoApplyLegacyBtn" class="secondary" disabled>Import to RTDB</button>
      </div>
      <span id="memoLegacySummary" class="small"></span>
    </div>

    <div id="memoErr" class="err"></div>
    <div id="memoOk" class="ok"></div>

    <div id="memoSavedBanner" class="subbox row hidden" style="justify-content:space-between;">
      <span id="memoSavedText" class="small fw-bold"></span>
      <button type="button" id="memoResetBtn" class="ghost">Reset All to Present (Clear)</button>
    </div>

    <div class="subbox row">
      <label class="small fw-bold">QPID Filter:
        <select id="memoCodeFilter"><option value="ALL">All Paper Codes</option></select>
      </label>
      <label class="small fw-bold">Station:
        <input id="memoPlace" value="Sampla" style="width:130px;" />
      </label>
      <label class="small fw-bold">Officer Name:
        <input id="memoOfficerName" placeholder="Centre Supdt. / Clerk" style="width:200px;" />
      </label>
      <label class="small fw-bold">Mobile:
        <input id="memoOfficerMobile" placeholder="10-digit Mobile" style="width:140px;" />
      </label>
    </div>

    <div id="memoCodeCards" class="memo-cards-grid"></div>
    <div id="memoCountsStrip" class="subbox row" style="justify-content:space-between;"></div>

    <div style="max-height:380px;overflow:auto;border:1px solid #e2e8f0;border-radius:8px;">
      <table class="memo-table">
        <thead>
          <tr>
            <th style="width:120px;">Roll Number</th>
            <th style="width:95px;">QPID</th>
            <th>Student Name</th>
            <th class="chk-col">Present</th>
            <th class="chk-col">Stray</th>
            <th class="chk-col">UMC</th>
            <th class="chk-col">Extra Sheet</th>
          </tr>
        </thead>
        <tbody id="memoTableBody"></tbody>
      </table>
    </div>

    <div class="subbox row" style="justify-content:center;margin-top:12px;">
      <button type="button" id="memoPrintBtn">Print Official Memos (+ Proforma)</button>
      <button type="button" id="memoProformaPrintBtn" class="secondary">Print Proforma Only</button>
      <button type="button" id="memoProformaExcelBtn" class="ghost">Download Proforma (.xlsx)</button>
    </div>

    <div id="memoPreviewArea" style="margin-top:14px;"></div>
  `;

  const setErr = (m) => { container.querySelector("#memoErr").textContent = m || ""; if (m) container.querySelector("#memoOk").textContent = ""; };
  const setOk = (m) => { container.querySelector("#memoOk").textContent = m || ""; if (m) container.querySelector("#memoErr").textContent = ""; };

  const mKey = (roll, code) => `${String(roll).trim()}_${normalizeQpid(code)}`;
  const isGlobalLocked = () => isLockedFlag(frameLocks?.memo);
  const isCodeLocked = (code) => isGlobalLocked() || isLockedFlag(findCodeLockEntry(codeLocks, code));

  const placeEl = container.querySelector("#memoPlace");
  const offNameEl = container.querySelector("#memoOfficerName");
  const offMobEl = container.querySelector("#memoOfficerMobile");
  try {
    placeEl.value = localStorage.getItem(metaKey("place")) || "Sampla";
    offNameEl.value = localStorage.getItem(metaKey("off_name")) || "";
    offMobEl.value = localStorage.getItem(metaKey("off_mob")) || "";
  } catch (_) {}

  function saveMeta() {
    try {
      localStorage.setItem(metaKey("place"), placeEl.value.trim() || "Sampla");
      localStorage.setItem(metaKey("off_name"), offNameEl.value.trim());
      localStorage.setItem(metaKey("off_mob"), offMobEl.value.trim());
    } catch (_) {}
    renderPreview();
  }
  [placeEl, offNameEl, offMobEl].forEach((el) => el.addEventListener("input", saveMeta));

  // Legacy Excel dry-run preview & import
  const legacyFileEl = container.querySelector("#memoLegacyFile");
  const legacySumEl = container.querySelector("#memoLegacySummary");
  const applyLegacyBtn = container.querySelector("#memoApplyLegacyBtn");

  container.querySelector("#memoPreviewLegacyBtn").addEventListener("click", () => {
    const file = legacyFileEl.files?.[0];
    if (!file) return setErr("Pehle legacy Excel file chunein.");
    if (typeof window.XLSX === "undefined") return setErr("SheetJS (XLSX) load nahi hui.");
    const reader = new FileReader();
    reader.onload = (ev) => {
      try {
        const wb = window.XLSX.read(new Uint8Array(ev.target.result), { type: "array" });
        const targetUser = String(username || "").trim().toLowerCase();
        const matchUser = (row) => {
          const ru = String(row?.Username ?? row?.username ?? "").trim().toLowerCase();
          return !targetUser || !ru || ru === targetUser;
        };
        const mRows = wb.Sheets.Memo_State_Store ? window.XLSX.utils.sheet_to_json(wb.Sheets.Memo_State_Store).filter(matchUser) : [];
        const lRows = wb.Sheets.Locks_Master ? window.XLSX.utils.sheet_to_json(wb.Sheets.Locks_Master).filter(matchUser) : [];
        const cRows = wb.Sheets.Code_Locks_Master ? window.XLSX.utils.sheet_to_json(wb.Sheets.Code_Locks_Master).filter(matchUser) : [];
        pendingWorkbook = wb;
        applyLegacyBtn.disabled = false;
        legacySumEl.textContent = `Preview (${username || "all"}): Memo rows ${mRows.length}, Locks ${lRows.length}, Code Locks ${cRows.length}`;
        setOk("Dry-run ready. Verify count aur 'Import to RTDB' dabayein.");
      } catch (e) {
        pendingWorkbook = null;
        applyLegacyBtn.disabled = true;
        setErr(e.message || "Excel read failed.");
      }
    };
    reader.readAsArrayBuffer(file);
  });

  applyLegacyBtn.addEventListener("click", async () => {
    if (!pendingWorkbook) return setErr("Pehle Preview Import karein.");
    try {
      const res = await importLegacyMemoAndLocksFromWorkbook(pendingWorkbook, username);
      applyLegacyBtn.disabled = true;
      pendingWorkbook = null;
      legacyFileEl.value = "";
      setOk(`Imported: ${res.memoGroupsImported} memo groups, ${res.locksImported} locks, ${res.codeLocksImported} code locks.`);
    } catch (e) {
      setErr(e.message || "Import failed.");
    }
  });

  function buildCodePayload(code) {
    const clean = normalizeQpid(code);
    const out = {};
    dayData.students
      .filter((s) => normalizeQpid(s.code) === clean)
      .forEach((s) => {
        const k = mKey(s.roll, clean);
        const isPresent = statusMap[k] !== "A";
        const isUmc = umcMap[k] === true;
        out[s.roll] = {
          status: isPresent ? "P" : "A",
          isStray: strayMap[k] === true,
          isUmc,
          hasExtraSheet: isPresent && isUmc && extraMap[k] === true,
          name: s.name || "",
          course: (s.course || "") + (s.sem ? ` Sem-${s.sem}` : ""),
          subject: s.subject || ""
        };
      });
    return out;
  }

  function renderLockButtons() {
    const gBtn = container.querySelector("#memoGlobalLockBtn");
    const locked = isGlobalLocked();
    gBtn.className = locked ? "secondary" : "warn";
    gBtn.textContent = locked ? "Global Memo Locked" : "Global Memo Lock";
    container.querySelector("#memoSaveAllBtn").disabled = locked;
    container.querySelector("#memoResetBtn").disabled = locked || Object.values(codeLocks || {}).some((x) => isLockedFlag(x));
  }

  function renderCodeCards() {
    const wrap = container.querySelector("#memoCodeCards");
    const codes = Object.keys(dayData.strength || {});
    if (!codes.length) { wrap.innerHTML = "<small>No scheduled QPIDs for this frame.</small>"; return; }

    wrap.innerHTML = codes.map((rawCode) => {
      const code = normalizeQpid(rawCode);
      const list = dayData.students.filter((s) => normalizeQpid(s.code) === code);
      const absent = list.filter((s) => statusMap[mKey(s.roll, code)] === "A").length;
      const present = list.length - absent;
      const locked = isCodeLocked(code);
      const isSaved = savedCodes.has(code);
      return `
        <div class="subbox memo-code-card">
          <div class="memo-code-head">
            <b>QPID ${esc(code)}</b>
            <span>${isSaved ? '<span class="badge badge-base">Saved</span>' : ""} ${locked ? '<span class="badge badge-ov">Locked</span>' : ""}</span>
          </div>
          <div class="memo-code-stats">Tot: ${list.length} | P: ${present} | A: ${absent}</div>
          <div class="memo-code-actions">
            <button type="button" class="ghost" data-save-code="${esc(code)}" ${locked ? "disabled" : ""}>Save</button>
            <button type="button" class="ghost" data-lock-code="${esc(code)}">${locked ? "Unlock" : "Lock"}</button>
          </div>
        </div>
      `;
    }).join("");

    wrap.querySelectorAll("[data-save-code]").forEach((btn) =>
      btn.addEventListener("click", async () => {
        const code = btn.dataset.saveCode;
        try {
          const r = await saveMemoCodeState(activeDate, activeShift, code, buildCodePayload(code), username);
          savedCodes.add(code);
          container.querySelector("#memoBadge").textContent = `Saved ${code} (P:${r.presentCount} A:${r.absentCount})`;
          setOk(`Saved QPID ${code}.`);
          renderCodeCards();
        } catch (e) { setErr(e.message); }
      })
    );

    wrap.querySelectorAll("[data-lock-code]").forEach((btn) =>
      btn.addEventListener("click", async () => {
        const code = btn.dataset.lockCode;
        if (isGlobalLocked()) return setErr("Global Memo Lock active hai.");
        const next = !isLockedFlag(findCodeLockEntry(codeLocks, code));
        try {
          if (next) await saveMemoCodeState(activeDate, activeShift, code, buildCodePayload(code), username);
          await saveFrameCodeLock(activeDate, activeShift, code, next, username);
          setOk(`QPID ${code} ${next ? "locked" : "unlocked"}.`);
        } catch (e) { setErr(e.message); }
      })
    );
  }

  function renderCountsStrip() {
    const list = filterCode === "ALL"
      ? dayData.students
      : dayData.students.filter((s) => normalizeQpid(s.code) === filterCode);
    let p = 0, a = 0, stray = 0, umc = 0, extra = 0;
    list.forEach((s) => {
      const k = mKey(s.roll, s.code);
      const isP = statusMap[k] !== "A";
      const isU = umcMap[k] === true;
      if (isP) p++; else a++;
      if (strayMap[k]) stray++;
      if (isU) umc++;
      if (isP && isU && extraMap[k]) extra++;
    });
    container.querySelector("#memoCountsStrip").innerHTML = `
      <span><b>Total:</b> ${list.length}</span>
      <span><b>Present:</b> ${p}</span>
      <span><b>Absent:</b> ${a}</span>
      <span><b>Stray:</b> ${stray}</span>
      <span><b>UMC:</b> ${umc}</span>
      <span><b>Extra Sheet:</b> ${extra} (Consumed: ${p + extra})</span>
    `;
  }

  function renderTable() {
    const sel = container.querySelector("#memoCodeFilter");
    const codes = Object.keys(dayData.strength || {});
    sel.innerHTML = `<option value="ALL">All Paper Codes</option>` +
      codes.map((c) => `<option value="${esc(normalizeQpid(c))}" ${filterCode === normalizeQpid(c) ? "selected" : ""}>QPID ${esc(normalizeQpid(c))} (${dayData.strength[c]})</option>`).join("");

    const list = filterCode === "ALL"
      ? dayData.students
      : dayData.students.filter((s) => normalizeQpid(s.code) === filterCode);

    const tbody = container.querySelector("#memoTableBody");
    if (!list.length) {
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;color:#64748b;">No scheduled students for ${esc(fmtDate(activeDate))} (${esc(activeShift)}).</td></tr>`;
      renderCountsStrip();
      renderPreview();
      return;
    }

    tbody.innerHTML = list.map((s) => {
      const code = normalizeQpid(s.code);
      const k = mKey(s.roll, code);
      const locked = isCodeLocked(code);
      const isP = statusMap[k] !== "A";
      const isStray = strayMap[k] === true;
      const isUmc = umcMap[k] === true;
      const isExtra = isP && isUmc && extraMap[k] === true;
      return `
        <tr>
          <td><b style="${isP ? "color:#15803d;" : "color:#b91c1c;text-decoration:line-through;"}">${esc(s.roll)}</b></td>
          <td><b>${esc(code)}</b></td>
          <td>${esc(s.name)}</td>
          <td class="chk-col"><input type="checkbox" data-act="p" data-k="${esc(k)}" data-c="${esc(code)}" ${isP ? "checked" : ""} ${locked ? "disabled" : ""} /></td>
          <td class="chk-col"><input type="checkbox" data-act="s" data-k="${esc(k)}" data-c="${esc(code)}" ${isStray ? "checked" : ""} ${locked ? "disabled" : ""} /></td>
          <td class="chk-col"><input type="checkbox" data-act="u" data-k="${esc(k)}" data-c="${esc(code)}" ${isUmc ? "checked" : ""} ${locked ? "disabled" : ""} /></td>
          <td class="chk-col"><input type="checkbox" data-act="e" data-k="${esc(k)}" data-c="${esc(code)}" ${isExtra ? "checked" : ""} ${(locked || !isP || !isUmc) ? "disabled" : ""} /></td>
        </tr>
      `;
    }).join("");

    tbody.querySelectorAll("input[type='checkbox']").forEach((chk) =>
      chk.addEventListener("change", () => {
        const k = chk.dataset.k;
        const code = chk.dataset.c;
        if (isCodeLocked(code)) return;
        const act = chk.dataset.act;
        if (act === "p") { statusMap[k] = chk.checked ? "P" : "A"; if (!chk.checked) extraMap[k] = false; }
        if (act === "s") strayMap[k] = chk.checked;
        if (act === "u") { umcMap[k] = chk.checked; if (!chk.checked) extraMap[k] = false; }
        if (act === "e") extraMap[k] = chk.checked;
        renderCodeCards();
        renderCountsStrip();
        renderTable();
      })
    );

    renderCountsStrip();
    renderPreview();
  }

  function collectProformaEntries() {
    const codes = [...new Set(dayData.students.map((s) => normalizeQpid(s.code)))];
    return codes.map((code) => {
      const list = dayData.students.filter((s) => normalizeQpid(s.code) === code);
      const cls = `${list[0]?.course || "BACHELOR OF ARTS"} ${list[0]?.sem || ""} Sem`.trim();
      const normal = list.filter((s) => statusMap[mKey(s.roll, code)] !== "A" && !umcMap[mKey(s.roll, code)] && !strayMap[mKey(s.roll, code)]).length;
      const stray = list.filter((s) => strayMap[mKey(s.roll, code)] === true).length;
      const total = normal + stray;
      return {
        className: cls,
        qpid: code,
        answerBooksDisplay: stray > 0 ? `${total} (${normal}+${stray} Stray)` : String(total)
      };
    });
  }

  function buildProformaHtml(entries) {
    const prof = window.mduPortal?.getProfile() || {};
    const college = prof.collegeName || "GOVT. COLLEGE SAMPLA";
    const centre = prof.centreCode || "819";
    const dispDate = fmtDate(activeDate);
    const officer = offNameEl.value.trim();
    const mob = offMobEl.value.trim();
    const totalRows = Math.max(10, entries.length);

    const rowsHtml = Array.from({ length: totalRows }, (_, i) => {
      const it = entries[i];
      return `<tr style="height:36px;">
        <td style="border:1.5px solid #000;font-weight:bold;">${i + 1}.</td>
        <td style="border:1.5px solid #000;font-weight:bold;">${it ? esc(dispDate) : ""}</td>
        <td colspan="2" style="border:1.5px solid #000;font-weight:bold;padding:3px 6px;">${it ? esc(it.className) : ""}</td>
        <td style="border:1.5px solid #000;font-weight:bold;">${it ? esc(centre) : ""}</td>
        <td style="border:1.5px solid #000;font-weight:bold;">${it ? esc(activeShift) : ""}</td>
        <td style="border:1.5px solid #000;font-weight:bold;">${it ? esc(it.qpid) : ""}</td>
        <td style="border:1.5px solid #000;font-weight:bold;">${it ? esc(it.answerBooksDisplay) : ""}</td>
      </tr>`;
    }).join("");

    return `
      <div class="memo-sheet" style="font-family:'Times New Roman',Times,serif;color:#000;padding:20px 25px;background:#fff;page-break-after:always;">
        <table style="width:100%;border-collapse:collapse;font-size:13.5px;text-align:center;">
          <thead>
            <tr><th colspan="8" style="border:1.5px solid #000;padding:8px;font-size:18px;letter-spacing:1px;">PROFORMA</th></tr>
            <tr>
              <th colspan="3" style="border:1.5px solid #000;padding:8px 10px;text-align:left;vertical-align:top;width:38%;">
                Name of Examination Centre :-<br><span style="font-size:14px;">${esc(college)} (Centre ${esc(centre)})</span>
              </th>
              <th colspan="5" style="border:1.5px solid #000;padding:8px 10px;text-align:left;vertical-align:top;width:62%;">
                Name/Mobile No. of Centre Supdt. / Clerk: ${esc(officer)}<br>
                <span style="display:inline-block;margin-left:110px;">Mob. No:- ${esc(mob)}</span>
              </th>
            </tr>
            <tr style="background:#f5f5f5;">
              <th style="border:1.5px solid #000;padding:6px 4px;width:7%;">Sr. No.</th>
              <th style="border:1.5px solid #000;padding:6px 4px;width:15%;">Date of Examination</th>
              <th colspan="2" style="border:1.5px solid #000;padding:6px 4px;width:28%;">Class Name</th>
              <th style="border:1.5px solid #000;padding:6px 4px;width:10%;">Centre No.</th>
              <th style="border:1.5px solid #000;padding:6px 4px;width:14%;">Morning/Evening</th>
              <th style="border:1.5px solid #000;padding:6px 4px;width:12%;">QPID</th>
              <th style="border:1.5px solid #000;padding:6px 4px;width:14%;">No. of Answer Books</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
        <div style="text-align:right;margin-top:65px;padding-right:15px;font-size:15px;font-weight:bold;">Centre Superintendent</div>
      </div>
    `;
  }

  function buildMemosHtml() {
    if (!dayData.students.length) return "";
    const prof = window.mduPortal?.getProfile() || {};
    const college = prof.collegeName || "GOVT. COLLEGE SAMPLA";
    const centre = prof.centreCode || "819";
    const dispDate = fmtDate(activeDate);
    const place = placeEl.value.trim() || "Sampla";
    const codes = filterCode === "ALL" ? [...new Set(dayData.students.map((s) => normalizeQpid(s.code)))] : [filterCode];

    let html = "";
    codes.forEach((code) => {
      const list = dayData.students.filter((s) => normalizeQpid(s.code) === code);
      if (!list.length) return;
      const cls = `${list[0].course || "BACHELOR OF ARTS"} ${list[0].sem || ""} Sem`.trim();
      const subj = list[0].subject || "";
      const normal = list.filter((s) => statusMap[mKey(s.roll, code)] !== "A" && !umcMap[mKey(s.roll, code)] && !strayMap[mKey(s.roll, code)]);
      const absent = list.filter((s) => statusMap[mKey(s.roll, code)] === "A" && !strayMap[mKey(s.roll, code)]);
      const stray = list.filter((s) => strayMap[mKey(s.roll, code)] === true);
      const umc = list.filter((s) => umcMap[mKey(s.roll, code)] === true);

      const page = (desp, abs, str, isUmcPage) => `
        <div class="memo-sheet" style="font-family:'Times New Roman',Times,serif;color:#000;page-break-after:always;font-size:14px;padding:15px 25px;position:relative;overflow:hidden;background:#fff;margin-bottom:14px;border:1px solid #cbd5e1;">
          ${isUmcPage ? `<div style="position:absolute;top:50%;left:50%;transform:translate(-50%,-50%) rotate(-32deg);font-size:140px;font-weight:900;color:rgba(0,0,0,0.12);letter-spacing:18px;pointer-events:none;">UMC</div>` : ""}
          <h3 style="text-align:center;font-weight:bold;margin:0;font-size:20px;">MAHARSHI DAYANAND UNIVERSITY ROHTAK</h3>
          <p style="text-align:center;font-weight:bold;margin:0;font-size:11px;">(A State University established under Haryana Act No. 25 of 1975)<br>NAAC Accredited 'A+' Grade</p>
          <h5 style="text-align:center;font-weight:bold;margin:6px 0;font-size:15px;text-decoration:underline;">MEMO FOR SECRECY OFFICE</h5>
          <p style="text-align:center;margin:0;font-size:10px;">(To be used for the examinations mentioned against Rule No. 27 of the Book of Instructions for Superintendents)</p>
          <div style="font-size:11px;margin-top:4px;line-height:1.25;">
            <b>Note: 1.</b> Superintendents are requested to send this memo slip to the Dy./Asstt. Registrar (Secrecy) packed inside THE PACKET ALONG WITH THE ANSWER-BOOKS.<br>
            <b>2.</b> Please see that the Memo should not be sent separately.
          </div>
          <table style="width:100%;margin-top:8px;font-size:13px;border-collapse:collapse;line-height:2.1;">
            <tr>
              <td colspan="4"><span style="border-bottom:1px solid #000;display:inline-block;width:100%;font-weight:bold;text-align:center;">${esc(cls)}</span></td>
              <td style="text-align:center;width:18%;">Examination/Subject</td>
              <td colspan="3"><span style="border-bottom:1px solid #000;display:inline-block;width:100%;font-weight:bold;text-align:center;">${esc(subj)}</span></td>
              <td style="text-align:right;width:6%;">Paper</td>
              <td style="width:12%;"><span style="border-bottom:1px solid #000;display:inline-block;width:100%;font-weight:bold;text-align:center;">${esc(code)}</span></td>
            </tr>
            <tr>
              <td style="width:8%;">Station</td>
              <td colspan="3"><span style="border-bottom:1px solid #000;display:inline-block;width:100%;font-weight:bold;text-align:center;">${esc(place)}</span></td>
              <td style="text-align:center;">Name of the Building</td>
              <td colspan="5"><span style="border-bottom:1px solid #000;display:inline-block;width:100%;font-weight:bold;text-align:center;font-size:12px;">${esc(college)}</span></td>
            </tr>
            <tr>
              <td>Centre No.</td>
              <td colspan="2"><span style="border-bottom:1px solid #000;display:inline-block;width:100%;font-weight:bold;text-align:center;">${esc(centre)}</span></td>
              <td style="text-align:right;width:8%;">Dated</td>
              <td colspan="6"><span style="border-bottom:1px solid #000;display:inline-block;width:100%;font-weight:bold;text-align:center;">${esc(dispDate)} (${esc(activeShift)})</span></td>
            </tr>
          </table>
          <div style="margin-top:12px;font-size:13px;">
            <div style="font-weight:bold;">Roll Nos. of the candidates whose Answer-books have been despatched :-</div>
            <div style="line-height:1.7;text-decoration:underline;text-decoration-style:dashed;min-height:85px;font-weight:bold;font-size:11pt;">${desp.map((x) => esc(x.roll)).join(", ") || "None"}</div>
          </div>
          <div style="margin-top:8px;font-size:13px;line-height:1.8;">
            <div><span>Total No. of Answer-books despatched</span> <span style="display:inline-block;font-weight:bold;text-align:center;width:35%;border-bottom:1px solid #000;">${desp.length} (${numberToWords(desp.length)} Only)</span></div>
            <div style="font-weight:bold;margin-top:4px;">Roll Nos. of Absentee:</div>
            <div style="line-height:1.6;font-weight:bold;min-height:24px;text-decoration:underline;text-decoration-style:dashed;font-size:11pt;">${abs.map((x) => esc(x.roll)).join(", ") || "None"}</div>
            <div><span>Total No. of absentees:</span> <span style="display:inline-block;font-weight:bold;text-align:center;width:40%;border-bottom:1px solid #000;">${abs.length} (${numberToWords(abs.length)} Only)</span></div>
            <div><span>Roll Nos. of candidates whose Answer-books have been sent as stray</span> <span style="display:inline-block;font-weight:bold;text-align:center;width:32%;border-bottom:1px solid #000;">${str.map((x) => esc(x.roll)).join(", ") || "None"}</span></div>
            <div><span>Total of Stray Answer-Books:</span> <span style="display:inline-block;font-weight:bold;text-align:center;width:40%;border-bottom:1px solid #000;">${str.length} (${numberToWords(str.length)} Only)</span></div>
          </div>
          <div style="text-align:right;margin-top:26px;font-weight:bold;font-size:13px;">(Signature of the Superintendent)</div>
          <div style="margin-top:14px;font-size:10px;line-height:1.25;border-top:1px solid #000;padding-top:3px;">
            <b>Note:</b> In case any mistake is found by the Secrecy Section for wrong entry, Rs.1/- per error will be deducted from the remuneration of the Superintendent.<br>
            Superintendents should satisfy themselves that the Roll Nos. mentioned here tally with those given on Answer-Books.
          </div>
        </div>
      `;

      html += page(normal, absent, stray, false);
      if (umc.length) html += page(umc, [], [], true);
    });

    const entries = collectProformaEntries();
    if (entries.length > 1) html += buildProformaHtml(entries);
    return html;
  }

  function renderPreview() {
    container.querySelector("#memoPreviewArea").innerHTML = buildMemosHtml();
  }

  function openPrintWindow(html) {
    if (!html) return setErr("Load data first.");
    const w = window.open("", "_blank");
    w.document.write(`<!DOCTYPE html><html><head><title>MDU Memo</title><style>@page{size:A4 portrait;margin:6mm;}body{margin:0;}</style></head><body>${html}<script>setTimeout(()=>window.print(),250)<\/script></body></html>`);
    w.document.close();
  }

  container.querySelector("#memoCodeFilter").addEventListener("change", (e) => { filterCode = e.target.value; renderTable(); });

  container.querySelector("#memoSaveAllBtn").addEventListener("click", async () => {
    if (isGlobalLocked()) return setErr("Global Memo Lock active hai.");
    const map = {};
    [...new Set(dayData.students.map((s) => normalizeQpid(s.code)))].forEach((c) => {
      if (!isCodeLocked(c)) map[c] = buildCodePayload(c);
    });
    const r = await saveAllMemoCodesForShift(activeDate, activeShift, map, username);
    Object.keys(map).forEach((c) => savedCodes.add(c));
    container.querySelector("#memoBadge").textContent = `Saved (P:${r.presentCount} A:${r.absentCount} E:${r.extraCount})`;
    setOk("All memos saved to Firebase RTDB.");
    renderCodeCards();
  });

  container.querySelector("#memoGlobalLockBtn").addEventListener("click", async () => {
    const next = !isGlobalLocked();
    if (next) {
      const map = {};
      [...new Set(dayData.students.map((s) => normalizeQpid(s.code)))].forEach((c) => { map[c] = buildCodePayload(c); });
      await saveAllMemoCodesForShift(activeDate, activeShift, map, username);
    }
    await saveFrameModuleLock(activeDate, activeShift, "memo", next, username);
    setOk(`Global Memo ${next ? "locked" : "unlocked"}.`);
  });

  container.querySelector("#memoResetBtn").addEventListener("click", async () => {
    if (!confirm("Saved memo clear karke sabhi students ko Present karein?")) return;
    await clearMemoShift(activeDate, activeShift);
    statusMap = {}; strayMap = {}; umcMap = {}; extraMap = {}; savedCodes.clear();
    container.querySelector("#memoSavedBanner").classList.add("hidden");
    container.querySelector("#memoBadge").textContent = "Cleared";
    renderCodeCards(); renderTable();
  });

  container.querySelector("#memoPrintBtn").addEventListener("click", () => openPrintWindow(buildMemosHtml()));
  container.querySelector("#memoProformaPrintBtn").addEventListener("click", () => openPrintWindow(buildProformaHtml(collectProformaEntries())));
  container.querySelector("#memoProformaExcelBtn").addEventListener("click", () => {
    if (typeof XLSX === "undefined") return setErr("SheetJS not loaded.");
    const entries = collectProformaEntries();
    if (!entries.length) return setErr("Load data first.");
    const aoa = [
      ["PROFORMA"],
      ["Sr. No.", "Date", "Class Name", "Centre No.", "Shift", "QPID", "Answer Books"],
      ...entries.map((e, i) => [i + 1, fmtDate(activeDate), e.className, window.mduPortal?.getProfile()?.centreCode || "819", activeShift, e.qpid, e.answerBooksDisplay])
    ];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), "PROFORMA");
    XLSX.writeFile(wb, `University_Proforma_${activeDate}_${activeShift}.xlsx`);
  });

  async function loadFrame() {
    filterCode = "ALL";
    statusMap = {}; strayMap = {}; umcMap = {}; extraMap = {}; savedCodes.clear();
    container.querySelector("#memoFrameChip").textContent = `${fmtDate(activeDate)} (${activeShift})`;
    container.querySelector("#memoSavedBanner").classList.add("hidden");

    dayData = await loadExamDayStudents(activeDate, activeShift);
    if (destroyed) return;
    onCounts?.({ students: dayData.students.length });

    unsubMemo?.();
    unsubLocks?.();
    unsubCodeLocks?.();

    unsubMemo = subscribeMemoShift(activeDate, activeShift, ({ statesByCode, savedCodes: codes }) => {
      if (destroyed) return;
      savedCodes = new Set((codes || []).map((c) => normalizeQpid(c)));

      const normStatesByCode = {};
      Object.entries(statesByCode || {}).forEach(([c, rollMap]) => {
        const cleanCode = normalizeQpid(c);
        normStatesByCode[cleanCode] = {};
        Object.entries(rollMap || {}).forEach(([r, st]) => {
          normStatesByCode[cleanCode][String(r).trim()] = st;
          normStatesByCode[cleanCode][normRoll(r)] = st;
        });
      });

      dayData.students.forEach((s) => {
        const code = normalizeQpid(s.code);
        const rm = normStatesByCode[code] || {};
        const st = rm[String(s.roll).trim()] || rm[normRoll(s.roll)];
        const k = mKey(s.roll, code);
        statusMap[k] = st?.status === "A" ? "A" : "P";
        strayMap[k] = Boolean(st?.isStray);
        umcMap[k] = Boolean(st?.isUmc);
        extraMap[k] = Boolean(st?.hasExtraSheet);
      });

      if (savedCodes.size > 0) {
        container.querySelector("#memoSavedBanner").classList.remove("hidden");
        container.querySelector("#memoSavedText").textContent = `Saved Memo loaded (${savedCodes.size} QPID).`;
        container.querySelector("#memoBadge").textContent = "Saved in RTDB";
      } else {
        container.querySelector("#memoBadge").textContent = "Ready";
      }
      renderCodeCards();
      renderTable();
    });

    unsubLocks = subscribeFrameLocks(activeDate, activeShift, (l) => {
      if (destroyed) return;
      frameLocks = l || {};
      renderLockButtons();
      renderCodeCards();
      renderTable();
    });

    unsubCodeLocks = subscribeFrameCodeLocks(activeDate, activeShift, (c) => {
      if (destroyed) return;
      codeLocks = c || {};
      renderLockButtons();
      renderCodeCards();
      renderTable();
    });

    renderCodeCards();
    renderTable();
  }

  if (window.mduPortal?.onFrameChange) {
    unsubFrame = window.mduPortal.onFrameChange((next) => {
      activeDate = normalizeDateISO(next.date) || activeDate;
      activeShift = next.shift || activeShift;
      loadFrame();
    });
  }

  loadFrame();

  return () => {
    destroyed = true;
    unsubMemo?.();
    unsubLocks?.();
    unsubCodeLocks?.();
    unsubFrame?.();
  };
}
