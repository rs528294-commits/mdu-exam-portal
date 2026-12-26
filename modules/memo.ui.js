import { ref, get, set, remove, onValue } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { rtdb } from "../config/firebase-config.js";
import {
  getMyCentreCode,
  getMyUsername,
  normDateISO,
  normShift,
  cleanCode,
  isTruthy,
  makeFrameKey
} from "../services/center-db.service.js";
import { loadExamDayStudents } from "../services/seating.service.js";
import {
  saveFrameModuleLock,
  saveFrameCodeLock
} from "../services/master-control.service.js";

function esc(v) {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtDate(iso) {
  const d = normDateISO(iso);
  const p = d.split("-");
  return p.length === 3 && p[0].length === 4 ? `${p[2]}-${p[1]}-${p[0]}` : d || "";
}

function numToWords(num) {
  const n = Math.max(0, Math.floor(Number(num) || 0));
  if (n === 0) return "Zero";
  const ones = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten",
    "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
  const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
  const two = (x) => (x < 20 ? ones[x] : tens[Math.floor(x / 10)] + (x % 10 ? " " + ones[x % 10] : ""));
  const three = (x) => (x < 100 ? two(x) : ones[Math.floor(x / 100)] + " Hundred" + (x % 100 ? " " + two(x % 100) : ""));
  let out = "";
  let rem = n;
  if (rem >= 100000) { out += two(Math.floor(rem / 100000)) + " Lakh "; rem %= 100000; }
  if (rem >= 1000) { out += two(Math.floor(rem / 1000)) + " Thousand "; rem %= 1000; }
  if (rem > 0) out += three(rem);
  return out.trim();
}

function memoPairKey(roll, code) {
  return `${String(roll ?? "").trim()}_${cleanCode(code)}`;
}

export function mountMemoBoard(container, { username, frame, onCounts }) {
  let activeDate = normDateISO(frame?.date) || new Date().toISOString().slice(0, 10);
  let activeShift = normShift(frame?.shift || "Morning");
  let loadSeq = 0;

  let globalMemoLocked = false;
  let codeLocksMap = {};
  let savedCodesSet = new Set();

  let dayData = { strength: {}, students: [] };
  let statusMap = {};     // key -> 'P' | 'A'
  let strayMap = {};      // key -> boolean
  let umcMap = {};        // key -> boolean
  let extraSheetMap = {}; // key -> boolean

  const userKey = String(username || getMyUsername() || "default").trim().toLowerCase();
  const placeKey = `mdu_exam_place_${userKey}`;
  const profNameKey = `mdu_proforma_name_${userKey}`;
  const profMobKey = `mdu_proforma_mob_${userKey}`;

  let unsubLocks = null;
  let unsubCodeLocks = null;
  let unsubFrame = null;
  let destroyed = false;

  container.innerHTML = `
    <style>
      .memo-wrap { display: flex; flex-direction: column; gap: 12px; }
      .memo-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 8px; }
      .memo-card { border: 1.5px solid #0284c7; background: #f0f9ff; border-radius: 8px; padding: 8px 10px; display: flex; justify-content: space-between; align-items: center; gap: 8px; }
      .memo-card.locked { border-color: #dc2626; background: #fef2f2; }
      .memo-strip { display: flex; flex-wrap: wrap; gap: 10px; justify-content: space-between; background: #fff; border: 1px solid #cbd5e1; border-radius: 8px; padding: 8px 12px; font-size: 13px; font-weight: 700; }
      .memo-table-box { max-height: 400px; overflow: auto; border: 1px solid #cbd5e1; border-radius: 8px; background: #fff; }
      .roll-p { color: #15803d; font-weight: 700; }
      .roll-a { color: #b91c1c; font-weight: 700; text-decoration: line-through; background: #fee2e2; padding: 2px 5px; border-radius: 4px; }
      .memo-preview-box { margin-top: 14px; border: 1.5px solid #0f172a; border-radius: 10px; padding: 14px; background: #fff; color: #000; }
      .memo-sheet { border: 1.5px solid #000; padding: 16px 22px; margin-bottom: 14px; background: #fff; color: #000; font-family: "Times New Roman", serif; position: relative; page-break-inside: avoid; }
      .memo-watermark { position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%) rotate(-32deg); font-size: 110px; font-weight: 900; color: rgba(0,0,0,0.1); pointer-events: none; user-select: none; }
    </style>

    <div class="subbox row" style="justify-content:space-between;">
      <div class="row">
        <h3 style="margin:0;">3. Live Memo &amp; Absentee Board</h3>
        <span id="memoFrameBadge" class="badge badge-base">${esc(fmtDate(activeDate))} (${esc(activeShift)})</span>
        <span id="memoStatusBadge" class="badge badge-base">No Data Loaded</span>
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

    <div id="memoAlertBox" class="subbox row hidden" style="justify-content:space-between;background:#eff6ff;border-color:#93c5fd;">
      <span id="memoAlertText" class="small fw-bold">Saved Memo record loaded.</span>
      <button type="button" id="memoResetBtn" class="warn">Reset All to Present (Clear)</button>
    </div>

    <div class="subbox row" style="align-items:flex-end;">
      <div style="flex:1;min-width:190px;">
        <label class="small fw-bold">Filter by Paper Code:</label>
        <select id="memoCodeFilter" style="width:100%;"><option value="ALL">All Paper Codes (Batch)</option></select>
      </div>
      <div style="width:150px;">
        <label class="small fw-bold">Place / Station:</label>
        <input id="memoPlaceInput" type="text" value="Sampla" style="width:100%;" />
      </div>
      <div style="flex:1;min-width:210px;">
        <label class="small fw-bold">Proforma: Centre Supdt. / Clerk:</label>
        <input id="memoOfficerName" type="text" placeholder="Dr. Jaipal / Sh. Anand Singh" style="width:100%;" />
      </div>
      <div style="width:170px;">
        <label class="small fw-bold">Proforma: Mobile No.:</label>
        <input id="memoOfficerMob" type="text" placeholder="10-digit Mobile" style="width:100%;" />
      </div>
    </div>

    <div id="memoCodeCards" class="memo-cards"></div>
    <div id="memoCountsStrip" class="memo-strip"></div>

    <div class="memo-table-box">
      <table>
        <thead>
          <tr>
            <th>Roll Number</th>
            <th>Paper Code</th>
            <th>Student Name</th>
            <th>Attendance (Tick = Present)</th>
            <th>Stray Case</th>
            <th>UMC</th>
            <th>Extra Sheet (UMC)</th>
          </tr>
        </thead>
        <tbody id="memoTableBody"></tbody>
      </table>
    </div>

    <div class="row" style="justify-content:center;margin-top:8px;">
      <button type="button" id="memoPrintAllBtn">Print Official Memos (+ Proforma)</button>
      <button type="button" id="memoPrintProfBtn" class="secondary">Print Proforma Only</button>
      <button type="button" id="memoExcelProfBtn" class="ghost">Download Proforma Excel (.xlsx)</button>
    </div>

    <div class="memo-preview-box">
      <div class="row" style="justify-content:space-between;margin-bottom:8px;">
        <strong>Official Memo &amp; Proforma Preview</strong>
        <span class="small" id="memoPreviewMeta">0 codes</span>
      </div>
      <div id="memoPreviewArea"></div>
    </div>
  `;

  const setErr = (m) => { container.querySelector("#memoErr").textContent = m || ""; if (m) container.querySelector("#memoOk").textContent = ""; };
  const setOk = (m) => { container.querySelector("#memoOk").textContent = m || ""; if (m) container.querySelector("#memoErr").textContent = ""; };

  const dateEl = container.querySelector("#memoDateInput");
  const shiftEl = container.querySelector("#memoShiftInput");
  const loadBtn = container.querySelector("#memoLoadBtn");
  const placeEl = container.querySelector("#memoPlaceInput");
  const offNameEl = container.querySelector("#memoOfficerName");
  const offMobEl = container.querySelector("#memoOfficerMob");
  const filterEl = container.querySelector("#memoCodeFilter");

  function loadMetaInputs() {
    try {
      placeEl.value = localStorage.getItem(placeKey) || "Sampla";
      offNameEl.value = localStorage.getItem(profNameKey) || "";
      offMobEl.value = localStorage.getItem(profMobKey) || "";
    } catch (_) {}
  }

  function saveMetaInputs() {
    try {
      localStorage.setItem(placeKey, (placeEl.value || "Sampla").trim());
      localStorage.setItem(profNameKey, (offNameEl.value || "").trim());
      localStorage.setItem(profMobKey, (offMobEl.value || "").trim());
    } catch (_) {}
    renderPreview();
  }

  function isCodeLocked(code) {
    const c = cleanCode(code);
    return globalMemoLocked || Boolean(codeLocksMap[c]?.locked);
  }

  function setStatusBadge(text, cls = "badge-base") {
    const b = container.querySelector("#memoStatusBadge");
    b.className = `badge ${cls}`;
    b.textContent = text;
  }

  function buildCodePayload(code) {
    const c = cleanCode(code);
    const list = dayData.students.filter((st) => cleanCode(st.code) === c);
    const out = {};
    list.forEach((st) => {
      const k = memoPairKey(st.roll, c);
      const isPresent = statusMap[k] !== "A";
      const isUmc = Boolean(umcMap[k]);
      out[st.roll] = {
        status: isPresent ? "P" : "A",
        isStray: Boolean(strayMap[k]),
        isUmc,
        hasExtraSheet: isPresent && isUmc && Boolean(extraSheetMap[k]),
        name: st.name || "",
        course: (st.course || "") + (st.sem ? ` Sem-${st.sem}` : ""),
        subject: st.subject || ""
      };
    });
    return out;
  }

  async function syncAnswerSheetLog() {
    const code = await getMyCentreCode();
    const fk = makeFrameKey(activeDate, activeShift);
    let presentCount = 0;
    let extraCount = 0;
    const extraRolls = new Set();

    dayData.students.forEach((st) => {
      const k = memoPairKey(st.roll, st.code);
      const isPresent = statusMap[k] !== "A";
      const isUmc = Boolean(umcMap[k]);
      if (isPresent) presentCount++;
      if (isPresent && isUmc && extraSheetMap[k]) {
        extraCount++;
        extraRolls.add(st.roll);
      }
    });

    await set(ref(rtdb, `centers/${code}/answerSheetLog/${fk}`), {
      username: username || getMyUsername(),
      date: activeDate,
      shift: activeShift,
      presentCount,
      extraSheetCount: extraCount,
      totalConsumed: presentCount + extraCount,
      extraRolls: [...extraRolls].join(", ") || "None",
      updatedAt: new Date().toISOString()
    });
  }

  async function saveCodeToRTDB(code, silent = false) {
    const c = cleanCode(code);
    if (isCodeLocked(c)) {
      if (!silent) setErr(`QPID ${c} locked hai.`);
      return;
    }
    const centreCode = await getMyCentreCode();
    const fk = makeFrameKey(activeDate, activeShift);
    const payload = buildCodePayload(c);
    await set(ref(rtdb, `centers/${centreCode}/memos/${fk}/${c}`), {
      username: username || getMyUsername(),
      date: activeDate,
      shift: activeShift,
      paperCode: c,
      students: payload,
      updatedAt: new Date().toISOString()
    });
    savedCodesSet.add(c);
    await syncAnswerSheetLog();
    renderCards();
    setStatusBadge(`Saved QPID ${c}`, "badge-base");
    if (!silent) setOk(`QPID ${c} memo saved.`);
  }

  async function saveAllToRTDB() {
    if (globalMemoLocked) return setErr("Global Memo Lock active hai.");
    const codes = [...new Set(dayData.students.map((s) => cleanCode(s.code)).filter((c) => !isCodeLocked(c)))];
    if (!codes.length) return setErr("Save karne ke liye koi unlocked QPID nahi hai.");
    for (const c of codes) {
      await saveCodeToRTDB(c, true);
    }
    setOk(`All memos saved (${codes.length} QPIDs).`);
  }

  async function resetAllToPresent() {
    if (globalMemoLocked || Object.values(codeLocksMap).some((x) => x?.locked)) {
      return setErr("Pehle locked memos unlock karein.");
    }
    if (!confirm("Is Date & Shift ka saved Memo record clear karke sabhi students ko Present karna hai?")) return;
    const centreCode = await getMyCentreCode();
    const fk = makeFrameKey(activeDate, activeShift);
    await remove(ref(rtdb, `centers/${centreCode}/memos/${fk}`));
    savedCodesSet.clear();
    dayData.students.forEach((st) => {
      const k = memoPairKey(st.roll, st.code);
      statusMap[k] = "P";
      strayMap[k] = false;
      umcMap[k] = false;
      extraSheetMap[k] = false;
    });
    await syncAnswerSheetLog();
    renderCards();
    renderTable();
    renderPreview();
    setOk("Memo cleared & reset to Present.");
  }

  function renderCards() {
    const cardsEl = container.querySelector("#memoCodeCards");
    const codes = Object.keys(dayData.strength || {});
    if (!codes.length) {
      cardsEl.innerHTML = `<div class="small" style="color:#64748b;">No active paper codes scheduled.</div>`;
      container.querySelector("#memoAlertBox").classList.add("hidden");
      return;
    }

    cardsEl.innerHTML = codes.map((rawCode) => {
      const c = cleanCode(rawCode);
      const locked = isCodeLocked(c);
      const isSaved = savedCodesSet.has(c);
      const list = dayData.students.filter((s) => cleanCode(s.code) === c);
      const abs = list.filter((s) => statusMap[memoPairKey(s.roll, c)] === "A").length;
      const pres = list.length - abs;
      return `
        <div class="memo-card ${locked ? "locked" : ""}">
          <div>
            <b>QPID ${esc(c)}</b> ${isSaved ? '<span class="badge badge-base">Saved</span>' : ""}
            <div class="small">Tot: ${list.length} | P: ${pres} | A: ${abs}</div>
          </div>
          <div class="row">
            <button type="button" class="ghost mc-save" data-c="${esc(c)}" ${locked ? "disabled" : ""}>Save</button>
            <button type="button" class="${locked ? "warn" : "secondary"} mc-lock" data-c="${esc(c)}">${locked ? "🔒" : "🔓"}</button>
          </div>
        </div>
      `;
    }).join("");

    cardsEl.querySelectorAll(".mc-save").forEach((b) => b.addEventListener("click", () => saveCodeToRTDB(b.dataset.c)));
    cardsEl.querySelectorAll(".mc-lock").forEach((b) => b.addEventListener("click", async () => {
      const c = b.dataset.c;
      const next = !Boolean(codeLocksMap[c]?.locked);
      await saveFrameCodeLock(activeDate, activeShift, c, next, username);
    }));

    const alertBox = container.querySelector("#memoAlertBox");
    if (savedCodesSet.size > 0) {
      alertBox.classList.remove("hidden");
      container.querySelector("#memoAlertText").textContent =
        `Saved Memo loaded (${savedCodesSet.size} QPIDs in memos & answerSheetLog).`;
      container.querySelector("#memoResetBtn").disabled = globalMemoLocked || Object.values(codeLocksMap).some((x) => x?.locked);
    } else {
      alertBox.classList.add("hidden");
    }
  }

  function renderCountsStrip() {
    const fCode = filterEl.value || "ALL";
    const list = fCode === "ALL" ? dayData.students : dayData.students.filter((s) => cleanCode(s.code) === fCode);
    let pres = 0, abs = 0, stray = 0, umc = 0, extra = 0;
    list.forEach((st) => {
      const k = memoPairKey(st.roll, st.code);
      const isP = statusMap[k] !== "A";
      const isU = Boolean(umcMap[k]);
      if (isP) pres++; else abs++;
      if (strayMap[k]) stray++;
      if (isU) umc++;
      if (isP && isU && extraSheetMap[k]) extra++;
    });
    container.querySelector("#memoCountsStrip").innerHTML = `
      <span>Total: ${list.length}</span>
      <span>Present: ${pres}</span>
      <span>Absent: ${abs}</span>
      <span>Stray: ${stray}</span>
      <span>UMC: ${umc}</span>
      <span>Extra Sheets: ${extra} (Consumed: ${pres + extra})</span>
    `;
  }

  function renderTable() {
    const fCode = filterEl.value || "ALL";
    const list = fCode === "ALL" ? dayData.students : dayData.students.filter((s) => cleanCode(s.code) === fCode);
    const tbody = container.querySelector("#memoTableBody");

    if (!list.length) {
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;color:#64748b;">No students loaded for this date &amp; shift.</td></tr>`;
      renderCountsStrip();
      return;
    }

    tbody.innerHTML = list.map((st) => {
      const c = cleanCode(st.code);
      const k = memoPairKey(st.roll, c);
      const locked = isCodeLocked(c);
      const isP = statusMap[k] !== "A";
      const isS = Boolean(strayMap[k]);
      const isU = Boolean(umcMap[k]);
      const isE = isP && isU && Boolean(extraSheetMap[k]);
      return `
        <tr>
          <td><span class="${isP ? "roll-p" : "roll-a"}">${esc(st.roll)}</span></td>
          <td><b>${esc(c)}</b></td>
          <td>${esc(st.name)}</td>
          <td><input type="checkbox" class="m-p" data-k="${esc(k)}" data-c="${esc(c)}" ${isP ? "checked" : ""} ${locked ? "disabled" : ""} /> ${isP ? "Present" : "Absent"}</td>
          <td><input type="checkbox" class="m-s" data-k="${esc(k)}" data-c="${esc(c)}" ${isS ? "checked" : ""} ${locked ? "disabled" : ""} /></td>
          <td><input type="checkbox" class="m-u" data-k="${esc(k)}" data-c="${esc(c)}" ${isU ? "checked" : ""} ${locked ? "disabled" : ""} /></td>
          <td><input type="checkbox" class="m-e" data-k="${esc(k)}" data-c="${esc(c)}" ${isE ? "checked" : ""} ${(locked || !isU || !isP) ? "disabled" : ""} /></td>
        </tr>
      `;
    }).join("");

    tbody.querySelectorAll(".m-p").forEach((el) => el.addEventListener("change", async () => {
      statusMap[el.dataset.k] = el.checked ? "P" : "A";
      if (!el.checked) extraSheetMap[el.dataset.k] = false;
      renderCards(); renderTable(); renderPreview();
      await saveCodeToRTDB(el.dataset.c, true);
    }));
    tbody.querySelectorAll(".m-s").forEach((el) => el.addEventListener("change", async () => {
      strayMap[el.dataset.k] = el.checked;
      renderCountsStrip(); renderPreview();
      await saveCodeToRTDB(el.dataset.c, true);
    }));
    tbody.querySelectorAll(".m-u").forEach((el) => el.addEventListener("change", async () => {
      umcMap[el.dataset.k] = el.checked;
      if (!el.checked) extraSheetMap[el.dataset.k] = false;
      renderCountsStrip(); renderTable(); renderPreview();
      await saveCodeToRTDB(el.dataset.c, true);
    }));
    tbody.querySelectorAll(".m-e").forEach((el) => el.addEventListener("change", async () => {
      extraSheetMap[el.dataset.k] = el.checked;
      renderCountsStrip();
      await saveCodeToRTDB(el.dataset.c, true);
    }));

    renderCountsStrip();
  }

  function buildProformaEntries() {
    const codes = [...new Set(dayData.students.map((s) => cleanCode(s.code)))];
    return codes.map((c) => {
      const list = dayData.students.filter((s) => cleanCode(s.code) === c);
      const first = list[0] || {};
      const className = `${first.course || "B.A."} ${first.sem ? `Sem-${first.sem}` : ""}`.trim();
      const normal = list.filter((s) => {
        const k = memoPairKey(s.roll, c);
        return statusMap[k] !== "A" && !umcMap[k] && !strayMap[k];
      }).length;
      const stray = list.filter((s) => strayMap[memoPairKey(s.roll, c)]).length;
      const totalDisp = normal + stray;
      return {
        className,
        qpid: c,
        answerBooksDisplay: stray > 0 ? `${totalDisp} (${normal}+${stray} Stray)` : `${totalDisp}`
      };
    });
  }

  function buildProformaHtml(entries) {
    const prof = window.mduPortal?.getProfile?.() || {};
    const college = prof.collegeName || "GOVT. COLLEGE SAMPLA";
    const centre = prof.centreCode || "819";
    const officer = offNameEl.value.trim();
    const mob = offMobEl.value.trim();
    const dispDate = fmtDate(activeDate);
    const rows = Array.from({ length: Math.max(10, entries.length) }, (_, i) => {
      const it = entries[i];
      return `<tr>
        <td>${i + 1}.</td><td>${it ? esc(dispDate) : ""}</td><td colspan="2">${it ? esc(it.className) : ""}</td>
        <td>${it ? esc(centre) : ""}</td><td>${it ? esc(activeShift) : ""}</td>
        <td>${it ? esc(it.qpid) : ""}</td><td>${it ? esc(it.answerBooksDisplay) : ""}</td>
      </tr>`;
    }).join("");

    return `
      <div class="memo-sheet">
        <h4 style="text-align:center;margin:0 0 8px;">PROFORMA</h4>
        <div class="row" style="justify-content:space-between;font-size:12.5px;margin-bottom:8px;">
          <div><b>Centre:</b> ${esc(college)} (${esc(centre)})</div>
          <div><b>Officer:</b> ${esc(officer)} | <b>Mob:</b> ${esc(mob)}</div>
        </div>
        <table>
          <thead><tr><th>Sr.</th><th>Date</th><th colspan="2">Class Name</th><th>Centre</th><th>Shift</th><th>QPID</th><th>Answer Books</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
        <div style="text-align:right;margin-top:24px;font-weight:700;">Centre Superintendent</div>
      </div>
    `;
  }

  function buildMemosHtml() {
    const prof = window.mduPortal?.getProfile?.() || {};
    const college = prof.collegeName || "GOVT. COLLEGE SAMPLA";
    const centre = prof.centreCode || "819";
    const place = (placeEl.value || "Sampla").trim();
    const dispDate = fmtDate(activeDate);
    const fCode = filterEl.value || "ALL";
    const codes = fCode === "ALL" ? [...new Set(dayData.students.map((s) => cleanCode(s.code)))] : [fCode];

    const pageHtml = (c, list, isUmc) => {
      const first = list[0] || {};
      const cls = `${first.course || "B.A."} ${first.sem || ""} Sem`.trim();
      const normal = list.filter((s) => {
        const k = memoPairKey(s.roll, c);
        return statusMap[k] !== "A" && !umcMap[k] && !strayMap[k];
      });
      const abs = list.filter((s) => statusMap[memoPairKey(s.roll, c)] === "A" && !strayMap[memoPairKey(s.roll, c)]);
      const stray = list.filter((s) => strayMap[memoPairKey(s.roll, c)]);
      const umcList = list.filter((s) => umcMap[memoPairKey(s.roll, c)]);
      const dispList = isUmc ? umcList : normal;
      const absList = isUmc ? [] : abs;
      const strayList = isUmc ? [] : stray;

      return `
        <div class="memo-sheet">
          ${isUmc ? `<div class="memo-watermark">UMC</div>` : ""}
          <h4 style="text-align:center;margin:0;">MAHARSHI DAYANAND UNIVERSITY ROHTAK</h4>
          <div style="text-align:center;font-weight:700;text-decoration:underline;margin:4px 0 8px;">MEMO FOR SECRECY OFFICE</div>
          <div class="row" style="justify-content:space-between;font-size:12.5px;margin-bottom:8px;">
            <span><b>Class:</b> ${esc(cls)}</span>
            <span><b>Subject:</b> ${esc(first.subject || "-")}</span>
            <span><b>Paper:</b> ${esc(c)}</span>
          </div>
          <div class="row" style="justify-content:space-between;font-size:12.5px;margin-bottom:8px;">
            <span><b>Station:</b> ${esc(place)}</span>
            <span><b>Building:</b> ${esc(college)} (${esc(centre)})</span>
            <span><b>Dated:</b> ${esc(dispDate)} (${esc(activeShift)})</span>
          </div>
          <div style="font-size:12.5px;margin-bottom:6px;"><b>Despatched (${dispList.length} - ${numToWords(dispList.length)} Only):</b> ${esc(dispList.map((x) => x.roll).join(", ") || "None")}</div>
          <div style="font-size:12.5px;margin-bottom:6px;"><b>Absentees (${absList.length} - ${numToWords(absList.length)} Only):</b> ${esc(absList.map((x) => x.roll).join(", ") || "None")}</div>
          <div style="font-size:12.5px;"><b>Stray (${strayList.length} - ${numToWords(strayList.length)} Only):</b> ${esc(strayList.map((x) => x.roll).join(", ") || "None")}</div>
        </div>
      `;
    };

    let out = "";
    const profEntries = buildProformaEntries();
    codes.forEach((c) => {
      const list = dayData.students.filter((s) => cleanCode(s.code) === c);
      if (!list.length) return;
      out += pageHtml(c, list, false);
      if (list.some((s) => umcMap[memoPairKey(s.roll, c)])) out += pageHtml(c, list, true);
    });
    if (profEntries.length > 1) out += buildProformaHtml(profEntries);
    return out;
  }

  function renderPreview() {
    const html = buildMemosHtml();
    container.querySelector("#memoPreviewArea").innerHTML = html || `<p style="color:#64748b;">Load Data ke baad memo preview yahan dikhega.</p>`;
    container.querySelector("#memoPreviewMeta").textContent = `${Object.keys(dayData.strength || {}).length} paper codes`;
  }

  async function bindFrame() {
    const seq = ++loadSeq;
    dateEl.value = activeDate;
    shiftEl.value = activeShift;
    container.querySelector("#memoFrameBadge").textContent = `${fmtDate(activeDate)} (${activeShift})`;
    loadBtn.disabled = true;
    loadBtn.textContent = "Loading...";

    try {
      const code = await getMyCentreCode();
      const fk = makeFrameKey(activeDate, activeShift);
      const [locksSnap, codeLocksSnap, memoSnap] = await Promise.all([
        get(ref(rtdb, `centers/${code}/locks/${fk}`)).catch(() => null),
        get(ref(rtdb, `centers/${code}/codeLocks/${fk}`)).catch(() => null),
        get(ref(rtdb, `centers/${code}/memos/${fk}`)).catch(() => null)
      ]);
      if (destroyed || seq !== loadSeq) return;

      globalMemoLocked = isTruthy(locksSnap?.val()?.memo ?? locksSnap?.val()?.locked);
      codeLocksMap = codeLocksSnap?.exists() ? codeLocksSnap.val() || {} : {};
      container.querySelector("#memoLockBtn").textContent = globalMemoLocked ? "Global Memo Locked" : "Global Memo Lock";

      dayData = await loadExamDayStudents(activeDate, activeShift, username);
      if (destroyed || seq !== loadSeq) return;

      statusMap = {}; strayMap = {}; umcMap = {}; extraSheetMap = {};
      dayData.students.forEach((st) => {
        const k = memoPairKey(st.roll, st.code);
        statusMap[k] = "P"; strayMap[k] = false; umcMap[k] = false; extraSheetMap[k] = false;
      });

      savedCodesSet.clear();
      const memoRaw = memoSnap?.exists() ? memoSnap.val() || {} : {};
      Object.entries(memoRaw).forEach(([cKey, node]) => {
        const c = cleanCode(cKey);
        savedCodesSet.add(c);
        const stMap = node?.students || {};
        Object.entries(stMap).forEach(([roll, st]) => {
          const k = memoPairKey(roll, c);
          if (statusMap[k] === undefined) return;
          statusMap[k] = st.status === "A" ? "A" : "P";
          strayMap[k] = Boolean(st.isStray);
          umcMap[k] = Boolean(st.isUmc);
          extraSheetMap[k] = statusMap[k] !== "A" && Boolean(st.isUmc) && Boolean(st.hasExtraSheet);
        });
      });

      filterEl.innerHTML = `<option value="ALL">All Paper Codes (Batch)</option>` +
        Object.keys(dayData.strength || {}).map((c) => `<option value="${esc(c)}">Paper Code: ${esc(c)} (${dayData.strength[c]})</option>`).join("");

      onCounts?.({ students: dayData.students.length });
      setStatusBadge(savedCodesSet.size ? "Saved in Database" : "Loaded (Ready)");
      renderCards();
      renderTable();
      renderPreview();
    } catch (e) {
      if (!destroyed && seq === loadSeq) setErr(e.message || "Memo load failed.");
    } finally {
      if (!destroyed && seq === loadSeq) { loadBtn.disabled = false; loadBtn.textContent = "Load Data"; }
    }
  }

  function openPrintWin(html) {
    if (!html) return setErr("Print karne ke liye koi data nahi hai.");
    const w = window.open("", "_blank");
    w.document.write(`<!DOCTYPE html><html><head><title>MDU Memo</title><style>@page{size:A4 portrait;margin:6mm;}body{font-family:"Times New Roman",serif;color:#000;}.memo-sheet{border:1.5px solid #000;padding:14px 20px;margin-bottom:10px;page-break-after:always;position:relative;}.memo-sheet:last-child{page-break-after:auto;}.memo-watermark{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%) rotate(-32deg);font-size:110px;font-weight:900;color:rgba(0,0,0,0.12);}table{width:100%;border-collapse:collapse;font-size:12px;text-align:center;}th,td{border:1.5px solid #000;padding:4px;}.row{display:flex;gap:8px;justify-content:space-between;flex-wrap:wrap;}</style></head><body>${html}<script>setTimeout(()=>window.print(),300)<\/script></body></html>`);
    w.document.close();
  }

  loadMetaInputs();
  placeEl.addEventListener("input", saveMetaInputs);
  offNameEl.addEventListener("change", saveMetaInputs);
  offMobEl.addEventListener("change", saveMetaInputs);
  filterEl.addEventListener("change", () => { renderTable(); renderPreview(); });

  loadBtn.addEventListener("click", () => {
    activeDate = normDateISO(dateEl.value) || activeDate;
    activeShift = normShift(shiftEl.value || activeShift);
    bindFrame();
  });
  container.querySelector("#memoSaveAllBtn").addEventListener("click", saveAllToRTDB);
  container.querySelector("#memoResetBtn").addEventListener("click", resetAllToPresent);
  container.querySelector("#memoLockBtn").addEventListener("click", async () => {
    await saveFrameModuleLock(activeDate, activeShift, "memo", !globalMemoLocked, username);
  });

  container.querySelector("#memoPrintAllBtn").addEventListener("click", () => openPrintWin(buildMemosHtml()));
  container.querySelector("#memoPrintProfBtn").addEventListener("click", () => openPrintWin(buildProformaHtml(buildProformaEntries())));
  container.querySelector("#memoExcelProfBtn").addEventListener("click", () => {
    if (typeof window.XLSX === "undefined") return;
    const entries = buildProformaEntries();
    const aoa = [["Sr. No.", "Date", "Class Name", "Centre No.", "Shift", "QPID", "No. of Answer Books"],
      ...entries.map((e, i) => [i + 1, fmtDate(activeDate), e.className, window.mduPortal?.getProfile?.()?.centreCode || "819", activeShift, e.qpid, e.answerBooksDisplay])];
    const wb = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(aoa), "PROFORMA");
    window.XLSX.writeFile(wb, `Proforma_${activeDate}_${activeShift}.xlsx`);
  });

  unsubLocks = subscribeCenterSection("locks", (raw) => {
    if (destroyed) return;
    const fk = makeFrameKey(activeDate, activeShift).toLowerCase();
    const entry = raw && Object.entries(raw).find(([k]) => k.toLowerCase() === fk)?.[1];
    globalMemoLocked = isTruthy(entry?.memo ?? entry?.locked);
    container.querySelector("#memoLockBtn").textContent = globalMemoLocked ? "Global Memo Locked" : "Global Memo Lock";
    renderCards(); renderTable();
  });

  unsubCodeLocks = subscribeCenterSection("codeLocks", (raw) => {
    if (destroyed) return;
    const fk = makeFrameKey(activeDate, activeShift).toLowerCase();
    const entry = raw && Object.entries(raw).find(([k]) => k.toLowerCase() === fk)?.[1];
    codeLocksMap = entry || {};
    renderCards(); renderTable();
  });

  if (window.mduPortal?.onFrameChange) {
    unsubFrame = window.mduPortal.onFrameChange((next) => {
      if (next.view && next.view !== "memo") return;
      activeDate = normDateISO(next.date) || activeDate;
      activeShift = normShift(next.shift || activeShift);
      bindFrame();
    });
  }

  bindFrame();

  return () => {
    destroyed = true;
    [unsubLocks, unsubCodeLocks, unsubFrame].forEach((fn) => fn?.());
  };
}
