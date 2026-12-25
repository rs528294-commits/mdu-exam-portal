import {
  subscribeMemoShift,
  saveMemoCodeState,
  saveAllMemoCodesForShift,
  clearMemoShift
} from "../services/memo.service.js";
import { loadExamDayStudents, normalizeDateISO, normCode } from "../services/seating.service.js";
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

  let unsubMemo = null;
  let unsubLocks = null;
  let unsubCodeLocks = null;
  let unsubFrame = null;
  let destroyed = false;

  const metaKey = (k) => `mdu_memo_${k}_${String(username || "default").toLowerCase()}`;

  container.innerHTML = `
    <div class="subbox">
      <div class="row" style="justify-content:space-between;">
        <div class="row">
          <h3 style="margin:0;">📝 Live Memo &amp; Absentee Board</h3>
          <span id="memoBadge" class="badge badge-base">No Data</span>
        </div>
        <div class="row">
          <button type="button" id="memoSaveAllBtn">💾 Save All Memos</button>
          <button type="button" id="memoGlobalLockBtn" class="warn">🔓 Global Memo Lock</button>
        </div>
      </div>
    </div>

    <div id="memoErr" class="err"></div>
    <div id="memoOk" class="ok"></div>

    <div id="memoSavedBanner" class="subbox row hidden" style="justify-content:space-between;">
      <span id="memoSavedText" class="small fw-bold"></span>
      <button type="button" id="memoResetBtn" class="ghost">🔄 Reset All to Present (Clear)</button>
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

    <div id="memoCodeCards" class="row" style="margin-bottom:10px;"></div>
    <div id="memoCountsStrip" class="subbox row" style="justify-content:space-between;"></div>

    <div style="max-height:380px;overflow:auto;border:1px solid #e2e8f0;border-radius:8px;">
      <table style="margin:0;">
        <thead>
          <tr>
            <th>Roll Number</th>
            <th>QPID</th>
            <th>Student Name</th>
            <th>Attendance (✓=P)</th>
            <th>Stray</th>
            <th>UMC</th>
            <th>Extra Sheet</th>
          </tr>
        </thead>
        <tbody id="memoTableBody"></tbody>
      </table>
    </div>

    <div class="subbox row" style="justify-content:center;margin-top:12px;">
      <button type="button" id="memoPrintBtn">🖨️ Print Official Memos (+ Proforma)</button>
      <button type="button" id="memoProformaPrintBtn" class="secondary">📄 Print Proforma Only</button>
      <button type="button" id="memoProformaExcelBtn" class="ghost">📊 Download Proforma (.xlsx)</button>
    </div>

    <div id="memoPreviewArea" style="margin-top:14px;"></div>
  `;

  const setErr = (m) => { container.querySelector("#memoErr").textContent = m || ""; if (m) container.querySelector("#memoOk").textContent = ""; };
  const setOk = (m) => { container.querySelector("#memoOk").textContent = m || ""; if (m) container.querySelector("#memoErr").textContent = ""; };

  const mKey = (roll, code) => `${String(roll).trim()}_${normalizeQpid(code)}`;
  const isGlobalLocked = () => Boolean(frameLocks?.memo?.locked);
  const isCodeLocked = (code) => isGlobalLocked() || Boolean(codeLocks?.[normalizeQpid(code)]?.locked);

  // Load saved local proforma meta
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
    gBtn.textContent = locked ? "🔒 Global Memo Locked" : "🔓 Global Memo Lock";
    container.querySelector("#memoSaveAllBtn").disabled = locked;
    container.querySelector("#memoResetBtn").disabled = locked || Object.values(codeLocks || {}).some((x) => x?.locked);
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
        <div class="subbox" style="margin:0;min-width:210px;">
          <div><b>QPID ${esc(code)}</b> ${isSaved ? '<span class="badge badge-base">Saved</span>' : ""} ${locked ? '<span class="badge badge-ov">Locked</span>' : ""}</div>
          <div class="small">Tot: ${list.length} | P: ${present} | A: ${absent}</div>
          <div class="row" style="margin-top:6px;">
            <button type="button" class="ghost" data-save-code="${esc(code)}" ${locked ? "disabled" : ""}>💾 Save</button>
            <button type="button" class="ghost" data-lock-code="${esc(code)}">${locked ? "🔒 Unlock" : "🔓 Lock"}</button>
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
          container.querySelector("#memoBadge").textContent = `✅ Saved ${code} (P:${r.presentCount} A:${r.absentCount})`;
          setOk(`Saved QPID ${code}.`);
          renderCodeCards();
        } catch (e) { setErr(e.message); }
      })
    );

    wrap.querySelectorAll("[data-lock-code]").forEach((btn) =>
      btn.addEventListener("click", async () => {
        const code = btn.dataset.lockCode;
        if (isGlobalLocked()) return setErr("Global Memo Lock active hai.");
        const next = !Boolean(codeLocks?.[code]?.locked);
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
          <td><input type="checkbox" data-act="p" data-k="${esc(k)}" data-c="${esc(code)}" ${isP ? "checked" : ""} ${locked ? "disabled" : ""} /></td>
          <td><input type="checkbox" data-act="s" data-k="${esc(k)}" data-c="${esc(code)}" ${isStray ? "checked" : ""} ${locked ? "disabled" : ""} /></td>
          <td><input type="checkbox" data-act="u" data-k="${esc(k)}" data-c="${esc(code)}" ${isUmc ? "checked" : ""} ${locked ? "disabled" : ""} /></td>
          <td><input type="checkbox" data-act="e" data-k="${esc(k)}" data-c="${esc(code)}" ${isExtra ? "checked" : ""} ${(locked || !isP || !isUmc) ? "disabled" : ""} /></td>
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
    const college = prof.collegeName || username;
    const centre = prof.centreCode || "";
    const dispDate = fmtDate(activeDate);
    const officer = offNameEl.value.trim();
    const mob = offMobEl.value.trim();
    const totalRows = Math.max(10, entries.length);

    const rowsHtml = Array.from({ length: totalRows }, (_, i) => {
      const it = entries[i];
      return `<tr style="height:34px;">
        <td style="border:1.5px solid #000;font-weight:bold;">${i + 1}.</td>
        <td style="border:1.5px solid #000;font-weight:bold;">${it ? esc(dispDate) : ""}</td>
        <td colspan="2" style="border:1.5px solid #000;font-weight:bold;">${it ? esc(it.className) : ""}</td>
        <td style="border:1.5px solid #000;font-weight:bold;">${it ? esc(centre) : ""}</td>
        <td style="border:1.5px solid #000;font-weight:bold;">${it ? esc(activeShift) : ""}</td>
        <td style="border:1.5px solid #000;font-weight:bold;">${it ? esc(it.qpid) : ""}</td>
        <td style="border:1.5px solid #000;font-weight:bold;">${it ? esc(it.answerBooksDisplay) : ""}</td>
      </tr>`;
    }).join("");

    return `
      <div class="memo-sheet" style="font-family:'Times New Roman',serif;color:#000;padding:18px 22px;background:#fff;border:1px solid #000;page-break-after:always;">
        <table style="width:100%;border-collapse:collapse;font-size:13px;text-align:center;">
          <thead>
            <tr><th colspan="8" style="border:1.5px solid #000;padding:7px;font-size:17px;">PROFORMA</th></tr>
            <tr>
              <th colspan="3" style="border:1.5px solid #000;padding:7px;text-align:left;">Centre: ${esc(college)} (${esc(centre)})</th>
              <th colspan="5" style="border:1.5px solid #000;padding:7px;text-align:left;">Supdt./Clerk: ${esc(officer)}<br>Mob: ${esc(mob)}</th>
            </tr>
            <tr>
              <th style="border:1.5px solid #000;">Sr.</th><th style="border:1.5px solid #000;">Date</th><th colspan="2" style="border:1.5px solid #000;">Class</th>
              <th style="border:1.5px solid #000;">Centre</th><th style="border:1.5px solid #000;">Shift</th><th style="border:1.5px solid #000;">QPID</th><th style="border:1.5px solid #000;">Answer Books</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
        <div style="text-align:right;margin-top:45px;font-weight:bold;">Centre Superintendent</div>
      </div>
    `;
  }

  function buildMemosHtml() {
    if (!dayData.students.length) return "";
    const prof = window.mduPortal?.getProfile() || {};
    const college = prof.collegeName || username;
    const centre = prof.centreCode || "";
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
        <div class="memo-sheet" style="font-family:'Times New Roman',serif;color:#000;padding:18px 24px;background:#fff;border:1px solid #000;margin-bottom:14px;position:relative;overflow:hidden;page-break-after:always;">
          ${isUmcPage ? `<div style="position:absolute;top:50%;left:50%;transform:translate(-50%,-50%) rotate(-32deg);font-size:130px;font-weight:900;color:rgba(0,0,0,0.12);pointer-events:none;">UMC</div>` : ""}
          <h3 style="text-align:center;margin:0;">MAHARSHI DAYANAND UNIVERSITY ROHTAK</h3>
          <div style="text-align:center;font-weight:bold;text-decoration:underline;margin:6px 0;">MEMO FOR SECRECY OFFICE</div>
          <div style="font-size:13px;margin:8px 0;">
            <b>Class:</b> ${esc(cls)} &nbsp;|&nbsp; <b>Subject:</b> ${esc(subj)} &nbsp;|&nbsp; <b>QPID:</b> ${esc(code)}<br>
            <b>Station:</b> ${esc(place)} &nbsp;|&nbsp; <b>Building:</b> ${esc(college)} &nbsp;|&nbsp; <b>Centre:</b> ${esc(centre)} &nbsp;|&nbsp; <b>Dated:</b> ${esc(dispDate)} (${esc(activeShift)})
          </div>
          <div style="margin-top:10px;font-size:13px;">
            <b>Despatched Roll Nos.:</b>
            <div style="border-bottom:1px dashed #000;padding:4px 0;font-weight:bold;">${desp.map((x) => esc(x.roll)).join(", ") || "None"}</div>
            <div style="margin-top:6px;"><b>Total Despatched:</b> ${desp.length} (${numberToWords(desp.length)} Only)</div>
            <div style="margin-top:8px;"><b>Absentee Roll Nos.:</b>
            <div style="border-bottom:1px dashed #000;padding:4px 0;font-weight:bold;">${abs.map((x) => esc(x.roll)).join(", ") || "None"}</div>
            <div style="margin-top:6px;"><b>Total Absentees:</b> ${abs.length} (${numberToWords(abs.length)} Only)</div>
            <div style="margin-top:8px;"><b>Stray Roll Nos.:</b> ${str.map((x) => esc(x.roll)).join(", ") || "None"} (Total: ${str.length})</div>
          </div>
          <div style="text-align:right;margin-top:36px;font-weight:bold;">(Signature of the Superintendent)</div>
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
    w.document.write(`<!DOCTYPE html><html><head><title>MDU Memo</title><style>@page{size:A4 portrait;margin:8mm;}body{margin:0;}</style></head><body>${html}<script>setTimeout(()=>window.print(),250)<\/script></body></html>`);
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
    container.querySelector("#memoBadge").textContent = `✅ Saved (P:${r.presentCount} A:${r.absentCount} E:${r.extraCount})`;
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
      ...entries.map((e, i) => [i + 1, fmtDate(activeDate), e.className, window.mduPortal?.getProfile()?.centreCode || "", activeShift, e.qpid, e.answerBooksDisplay])
    ];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), "PROFORMA");
    XLSX.writeFile(wb, `University_Proforma_${activeDate}_${activeShift}.xlsx`);
  });

  async function loadFrame() {
    filterCode = "ALL";
    statusMap = {}; strayMap = {}; umcMap = {}; extraMap = {}; savedCodes.clear();
    container.querySelector("#memoSavedBanner").classList.add("hidden");

    dayData = await loadExamDayStudents(activeDate, activeShift);
    if (destroyed) return;
    onCounts?.({ students: dayData.students.length });

    unsubMemo?.();
    unsubLocks?.();
    unsubCodeLocks?.();

    unsubMemo = subscribeMemoShift(activeDate, activeShift, ({ statesByCode, savedCodes: codes }) => {
      if (destroyed) return;
      savedCodes = new Set(codes || []);
      dayData.students.forEach((s) => {
        const code = normalizeQpid(s.code);
        const st = statesByCode?.[code]?.[s.roll];
        const k = mKey(s.roll, code);
        statusMap[k] = st?.status === "A" ? "A" : "P";
        strayMap[k] = Boolean(st?.isStray);
        umcMap[k] = Boolean(st?.isUmc);
        extraMap[k] = Boolean(st?.hasExtraSheet);
      });
      if (savedCodes.size > 0) {
        container.querySelector("#memoSavedBanner").classList.remove("hidden");
        container.querySelector("#memoSavedText").textContent = `📂 Saved Memo loaded (${savedCodes.size} QPID).`;
        container.querySelector("#memoBadge").textContent = "✅ Saved in RTDB";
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
