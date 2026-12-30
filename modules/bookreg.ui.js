import { ref, get, set, remove } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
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

function shiftRank(val) {
  const s = String(val || "").trim().toLowerCase();
  if (s === "morning" || s === "m" || s.startsWith("morn")) return 0;
  if (s === "evening" || s === "e" || s.startsWith("eve")) return 1;
  return 2;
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

function nowStamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getDate())}-${pad(d.getMonth() + 1)}-${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function parseFrameKey(key) {
  const m = String(key || "").trim().match(/^(\d{4}-\d{2}-\d{2})[_\s|]+(morning|evening|m|e)$/i);
  if (!m) return { date: "", shift: "" };
  return { date: normDateISO(m[1]), shift: normShift(m[2]) };
}

function parseNumericFromText(v) {
  if (typeof v === "number") return v;
  const m = String(v ?? "").match(/\d+/);
  return m ? Number(m[0]) : 0;
}

function computeMemoShiftTotals(rawMemo, targetUser, ignoreUser) {
  const shiftMap = {};
  const seenStudent = {};
  if (!rawMemo || typeof rawMemo !== "object") return [];
  const tUser = normUser(targetUser);

  const ingestCodeObj = (dt, sh, codeKey, info) => {
    if (!info || typeof info !== "object") return;
    const u = normUser(info.username ?? info.Username ?? "");
    if (!ignoreUser && u && tUser && u !== "undefined" && u !== tUser) return;

    const cleanDate = normDateISO(info.date ?? info.Date ?? dt);
    const cleanShift = normShift(info.shift ?? info.Shift ?? sh);
    if (!cleanDate) return;

    const cStr = normCode(info.paperCode ?? info.PaperCode ?? codeKey) || "UNSPECIFIED";
    const dsKey = `${cleanDate}||${cleanShift}`;

    if (!shiftMap[dsKey]) {
      shiftMap[dsKey] = {
        date: cleanDate,
        shift: cleanShift,
        appeared: 0,
        absent: 0,
        umc: 0,
        extra: 0,
        consumed: 0,
        extraRolls: []
      };
    }

    const studentsObj = info.students && typeof info.students === "object" ? info.students : {};
    const rollEntries = Object.entries(studentsObj);

    if (!rollEntries.length) {
      const pCnt = Number(info.presentCount ?? info.present ?? 0) || 0;
      const aCnt = Number(info.absentCount ?? info.absent ?? 0) || 0;
      const eCnt = Number(info.extraCount ?? info.extraSheets ?? 0) || 0;
      if (pCnt > 0 || aCnt > 0 || eCnt > 0) {
        const sObj = shiftMap[dsKey];
        sObj.appeared += pCnt;
        sObj.absent += aCnt;
        sObj.extra += eCnt;
        sObj.consumed = sObj.appeared + sObj.extra;
      }
      return;
    }

    rollEntries.forEach(([rollKey, st]) => {
      if (!st || typeof st !== "object") return;
      const roll = String(st.roll ?? st.rollNumber ?? rollKey ?? "").trim();
      if (!roll) return;

      const statusRaw = String(st.status ?? st.attendance ?? "P").trim().toUpperCase();
      const isPres = statusRaw !== "A" && statusRaw !== "ABSENT";
      const isUmc = isTruthy(st.isUmc ?? st.umc);
      const isExtra = isPres && isUmc && isTruthy(st.hasExtraSheet ?? st.extraSheet);

      const sObj = shiftMap[dsKey];
      const uniqKey = `${dsKey}||${cStr}||${roll}`;
      const prev = seenStudent[uniqKey];

      if (prev) {
        if (prev.isPres) sObj.appeared -= 1;
        else sObj.absent -= 1;
        if (prev.isUmc) sObj.umc -= 1;
        if (prev.isExtra) {
          sObj.extra -= 1;
          const idx = sObj.extraRolls.indexOf(roll);
          if (idx !== -1) sObj.extraRolls.splice(idx, 1);
        }
      }

      if (isPres) sObj.appeared += 1;
      else sObj.absent += 1;
      if (isUmc) sObj.umc += 1;
      if (isExtra) {
        sObj.extra += 1;
        if (!sObj.extraRolls.includes(roll)) sObj.extraRolls.push(roll);
      }

      seenStudent[uniqKey] = { isPres, isUmc, isExtra };
      sObj.consumed = sObj.appeared + sObj.extra;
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
          isUmc: Boolean(it.umc),
          hasExtraSheet: !isAbs && Boolean(it.umc) && Boolean(it.extraSheet)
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
      return shiftRank(sa) - shiftRank(sb);
    })
    .map((k) => shiftMap[k]);
}

function buildFallbackShiftsFromAnswerBooks(rawBooks) {
  if (!rawBooks || typeof rawBooks !== "object") return [];
  const map = {};
  Object.values(rawBooks).forEach((row) => {
    if (!row || typeof row !== "object") return;
    const dt = normDateISO(row["Exam Date"] ?? row.date ?? "");
    const sh = normShift(row.Shift ?? row.shift ?? "Morning");
    if (!dt) return;
    const appeared = Number(row["Present Students (Base Sheets)"] ?? row.presentCount ?? 0) || 0;
    const extra = Number(row["Extra Sheets (UMC 2nd)"] ?? row.extraCount ?? 0) || 0;
    const consumed = Number(row["Total Sheets Consumed"] ?? (appeared + extra)) || (appeared + extra);
    const rollsTxt = String(row["Extra Sheet Roll Nos"] ?? "").trim();
    const extraRolls = rollsTxt && rollsTxt.toLowerCase() !== "none" ? rollsTxt.split(/,\s*/).filter(Boolean) : [];
    const key = `${dt}||${sh}`;
    if (!map[key]) {
      map[key] = { date: dt, shift: sh, appeared, absent: 0, umc: extra, extra, consumed, extraRolls };
    }
  });
  return Object.keys(map)
    .sort((a, b) => {
      const [da, sa] = a.split("||");
      const [db, sb] = b.split("||");
      if (da !== db) return da.localeCompare(db);
      return shiftRank(sa) - shiftRank(sb);
    })
    .map((k) => map[k]);
}

function mapToEntries(rawObj, filterUser, ignoreUser) {
  if (!rawObj || typeof rawObj !== "object") return [];
  const uTarget = normUser(filterUser);
  const out = [];
  Object.entries(rawObj).forEach(([key, row]) => {
    if (!row || typeof row !== "object") return;
    const uRow = normUser(row.Username ?? row.username ?? "");
    if (!ignoreUser && uTarget && uRow && uRow !== uTarget) return;
    out.push({ key, row });
  });
  out.sort((a, b) => {
    const na = parseInt(String(a.key).replace(/\D+/g, ""), 10) || 0;
    const nb = parseInt(String(b.key).replace(/\D+/g, ""), 10) || 0;
    if (na !== nb) return na - nb;
    return String(a.key).localeCompare(String(b.key));
  });
  return out;
}

function nextKey(rawObj, prefix) {
  const keys = Object.keys(rawObj || {});
  let maxN = 0;
  keys.forEach((k) => {
    const m = String(k).match(new RegExp(`^${prefix}_(\\d+)$`));
    if (m) maxN = Math.max(maxN, parseInt(m[1], 10));
  });
  return `${prefix}_${maxN + 1}`;
}

export function mountBookRegisterModule(container, ctx = {}) {
  const prof = window.mduPortal?.getProfile?.() || {};
  const centreCode = String(ctx.centreCode || prof.centreCode || "819").trim();
  const userRaw = String(ctx.username || prof.username || "Pawan").trim();
  const userKey = normUser(userRaw || "pawan");
  const collegeTitle = String(prof.collegeName || "Govt. College Sampla (Rohtak)");

  const paths = {
    memo: `centers/${centreCode}/memoStates`,
    memosDirect: `centers/${centreCode}/memos`,
    chief: `centers/${centreCode}/chiefRegister`,
    centre: `centers/${centreCode}/bookRegister`,
    ec2m: `centers/${centreCode}/ec2m`,
    batches: `centers/${centreCode}/bookBatches`,
    answerBooks: `centers/${centreCode}/answerBooks`
  };

  let cache = {
    memoShifts: [],
    memoSource: "memoStates",
    chief: [],
    centre: [],
    ec2m: [],
    batches: [],
    rawChief: {},
    rawCentre: {},
    rawEc2m: {},
    rawBatches: {}
  };

  container.innerHTML = `
    <style>
      .abr-wrap { font-family: Arial, sans-serif; color: #0f172a; }
      .abr-toolbar { display:flex; flex-wrap:wrap; gap:6px; }
      .abr-grid { display:grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap:8px; margin-bottom:10px; }
      .abr-field label { display:block; font-size:11.5px; font-weight:700; margin-bottom:3px; color:#334155; }
      .abr-field input, .abr-field select { width:100%; }
      .abr-sheet { background:#fff; color:#000; border:1.5px solid #000; border-radius:6px; padding:12px 14px; overflow-x:auto; }
      .abr-sheet table { width:100%; border-collapse:collapse; font-size:11.5px; text-align:center; }
      .abr-sheet th, .abr-sheet td { border:1px solid #000; padding:4px 6px; }
      .abr-sheet th { background:#f1f5f9; }
      .abr-kpi { display:grid; grid-template-columns:repeat(auto-fit,minmax(160px,1fr)); gap:8px; margin-bottom:10px; }
      .abr-kpi div { background:#fff; border:1px solid #cbd5e1; border-radius:6px; padding:8px 10px; font-size:12.5px; font-weight:700; }
      .ec-note { font-size:11px; line-height:1.4; text-align:left; margin:6px 0; }
      .ec-inst { font-size:10.5px; line-height:1.35; text-align:left; margin:8px 0 0 0; }
      .ec-inst ol { margin:4px 0 0 18px; padding:0; }
      .ec-inst li { margin-bottom:2px; }
      .ec-signs { display:flex; justify-content:space-between; align-items:flex-end; margin-top:34px; font-size:11.5px; font-weight:700; text-align:center; page-break-inside:avoid; break-inside:avoid; }
      .ec-signs > div { width:31%; text-align:center; }
      @media print { .no-export, th.no-export, td.no-export { display:none !important; } }
    </style>

    <div class="abr-wrap">
      <div class="subbox row" style="justify-content:space-between;">
        <div class="row">
          <h3 style="margin:0;">8. Answer Book Register</h3>
          <span class="badge badge-base">Centre ${esc(centreCode)}</span>
        </div>
        <div class="abr-toolbar">
          <button type="button" class="ghost" data-abr-tab="chief">1️⃣ Chief Register</button>
          <button type="button" class="ghost" data-abr-tab="centre">2️⃣ Centre Register</button>
          <button type="button" class="ghost" data-abr-tab="ec2m">3️⃣ Ec-2(m) Statement</button>
          <button type="button" class="secondary" id="abrToggleBatchBtn">📦 Receipt Batches</button>
          <button type="button" class="warn" id="abrSyncMemoBtn">⚡ Auto-Sync (Batches + Memo)</button>
          <button type="button" class="ghost" id="abrExcelBtn">📥 Excel</button>
          <button type="button" id="abrRefreshBtn">🔄 Refresh</button>
        </div>
      </div>

      <div id="abrErr" class="err"></div>
      <div id="abrOk" class="ok"></div>

      <div class="abr-kpi">
        <div>Memo Shifts: <span id="abrKpiShifts">0</span></div>
        <div>Total Appeared (P): <span id="abrKpiApp">0</span></div>
        <div>Extra Sheets (UMC): <span id="abrKpiExt">0</span></div>
        <div>Total Consumed: <span id="abrKpiCons">0</span></div>
      </div>

      <div id="abrBatchBox" class="subbox hidden">
        <div class="row" style="justify-content:space-between;margin-bottom:8px;">
          <strong>📦 Answer-Book Receipt Batches (Multi-Batch Supply)</strong>
          <span id="batchModeBadge" class="badge badge-base">New Batch</span>
        </div>
        <input type="hidden" id="batchEditKey" value="" />
        <div class="abr-grid">
          <div class="abr-field"><label>Date</label><input id="batchDate" type="date" /></div>
          <div class="abr-field"><label>Shift</label><select id="batchShift"><option value="Morning">Morning</option><option value="Evening">Evening</option></select></div>
          <div class="abr-field"><label>Qty</label><input id="batchQty" type="number" min="0" placeholder="5000" /></div>
          <div class="abr-field"><label>Challan / Ref</label><input id="batchRef" type="text" placeholder="Challan No." /></div>
          <div class="abr-field"><label>Serial Range</label><input id="batchSerial" type="text" placeholder="1001-6000" /></div>
          <div class="abr-field" style="display:flex;align-items:flex-end;gap:6px;">
            <button type="button" id="batchSaveBtn" style="width:100%;">➕ Save Batch</button>
            <button type="button" class="ghost" id="batchCancelBtn">✖</button>
          </div>
        </div>
        <div class="abr-sheet">
          <table>
            <thead><tr><th>Date</th><th>Shift</th><th>Qty</th><th>Challan/Ref</th><th>Serial Range</th><th>Action</th></tr></thead>
            <tbody id="batchTableBody"></tbody>
          </table>
        </div>
      </div>

      <div id="abrTabChief" class="hidden">
        <div class="subbox">
          <div class="row" style="justify-content:space-between;margin-bottom:8px;">
            <strong>Register of the Superintendent-in-Chief (36 Pages)</strong>
            <span id="chfModeBadge" class="badge badge-base">New Entry</span>
          </div>
          <input type="hidden" id="chfEditKey" value="" />
          <div class="abr-grid">
            <div class="abr-field"><label>Session</label><input id="chfSession" type="text" value="Dec 2026" /></div>
            <div class="abr-field"><label>Folio No.</label><input id="chfFolio" type="text" value="01" /></div>
            <div class="abr-field"><label>Date/Entry</label><input id="chfEntry" type="text" placeholder="2026-12-11 / Morning" /></div>
            <div class="abr-field"><label>Opening (A)</label><input id="chfOpenA" type="number" value="0" /></div>
            <div class="abr-field"><label>Received (B)</label><input id="chfRecB" type="number" value="0" /></div>
            <div class="abr-field"><label>Challan / Ref</label><input id="chfRef" type="text" /></div>
            <div class="abr-field"><label>Centre No.</label><input id="chfCentre" type="text" value="${esc(centreCode)}" /></div>
            <div class="abr-field"><label>Issued Qty</label><input id="chfIssued" type="number" value="0" /></div>
            <div class="abr-field"><label>Issued Serials</label><input id="chfIssuedSer" type="text" /></div>
            <div class="abr-field"><label>Damaged Qty</label><input id="chfDmgQty" type="number" value="0" /></div>
            <div class="abr-field"><label>Damaged Serials</label><input id="chfDmgSer" type="text" /></div>
          </div>
          <div class="row">
            <button type="button" id="chfSaveBtn">💾 Save Chief Entry</button>
            <button type="button" class="ghost" id="chfCancelBtn">✖ Cancel</button>
            <button type="button" class="secondary" id="chfPrintBtn">🖨️ Print Official</button>
          </div>
        </div>
        <div id="abrChiefSheet" class="abr-sheet"></div>
      </div>

      <div id="abrTabCentre">
        <div class="subbox">
          <div class="row" style="justify-content:space-between;margin-bottom:8px;">
            <strong>Register of the Centre Superintendent (36 Pages) — Synced With Memo Totals</strong>
            <div class="row">
              <span id="ctrModeBadge" class="badge badge-base">New Entry</span>
              <button type="button" class="ghost" id="ctrCarryBtn">↩️ Carry-Forward Opening</button>
              <button type="button" class="ghost" id="ctrFromMemoBtn">⚡ Pull Shift From Memo</button>
            </div>
          </div>
          <input type="hidden" id="ctrEditKey" value="" />
          <div class="abr-grid">
            <div class="abr-field"><label>Date</label><input id="ctrDate" type="date" /></div>
            <div class="abr-field"><label>Shift</label><select id="ctrShift"><option value="Morning">Morning</option><option value="Evening">Evening</option></select></div>
            <div class="abr-field"><label>Session</label><input id="ctrSession" type="text" value="Dec 2026" /></div>
            <div class="abr-field"><label>Folio No.</label><input id="ctrFolio" type="text" value="01" /></div>
            <div class="abr-field"><label>Opening Stock</label><input id="ctrOpen" type="number" value="0" /></div>
            <div class="abr-field"><label>Received</label><input id="ctrRec" type="number" value="0" /></div>
            <div class="abr-field"><label>Chief Ref</label><input id="ctrChiefRef" type="text" /></div>
            <div class="abr-field"><label>Appeared (Memo P)</label><input id="ctrApp" type="number" value="0" /></div>
            <div class="abr-field"><label>Consumed (P+Extra)</label><input id="ctrCons" type="number" value="0" /></div>
            <div class="abr-field"><label>Serial Range</label><input id="ctrRange" type="text" /></div>
            <div class="abr-field"><label>Damaged Qty</label><input id="ctrDmgQty" type="number" value="0" /></div>
            <div class="abr-field"><label>Damaged Serials</label><input id="ctrDmgSer" type="text" /></div>
            <div class="abr-field"><label>Returned Qty</label><input id="ctrRetQty" type="number" value="0" /></div>
            <div class="abr-field"><label>Returned Serials</label><input id="ctrRetSer" type="text" /></div>
          </div>
          <div class="row">
            <button type="button" id="ctrSaveBtn">💾 Save Centre Entry</button>
            <button type="button" class="ghost" id="ctrCancelBtn">✖ Cancel</button>
            <button type="button" class="secondary" id="ctrPrintBtn">🖨️ Print Official</button>
          </div>
        </div>
        <div id="abrCentreSheet" class="abr-sheet"></div>
      </div>

      <div id="abrTabEc2m" class="hidden">
        <div class="subbox">
          <div class="row" style="justify-content:space-between;margin-bottom:8px;">
            <strong>MDU Ec-2(m) — Statement Showing Disposal of Blank Answer-Books</strong>
            <div class="row">
              <span id="ecModeBadge" class="badge badge-base">New Entry</span>
              <button type="button" class="ghost" id="ecAutoBtn">↩️ Auto-Fill From Centre &amp; Memo</button>
            </div>
          </div>
          <input type="hidden" id="ecEditKey" value="" />
          <div class="abr-grid">
            <div class="abr-field"><label>Station</label><input id="ecStation" type="text" value="Sampla (Rohtak)" /></div>
            <div class="abr-field"><label>Building</label><input id="ecBuilding" type="text" value="${esc(collegeTitle)}" /></div>
            <div class="abr-field"><label>Session</label><input id="ecSession" type="text" value="Dec 2026" /></div>
            <div class="abr-field"><label>36p Open</label><input id="ecS36" type="number" value="0" /></div>
            <div class="abr-field"><label>36p Rec</label><input id="ecR36" type="number" value="0" /></div>
            <div class="abr-field"><label>36p Cons</label><input id="ecC36" type="number" value="0" /></div>
            <div class="abr-field"><label>36p Trf</label><input id="ecT36" type="number" value="0" /></div>
            <div class="abr-field"><label>36p Dmg</label><input id="ecD36" type="number" value="0" /></div>
            <div class="abr-field"><label>40p Open</label><input id="ecS40" type="number" value="0" /></div>
            <div class="abr-field"><label>40p Rec</label><input id="ecR40" type="number" value="0" /></div>
            <div class="abr-field"><label>40p Cons</label><input id="ecC40" type="number" value="0" /></div>
            <div class="abr-field"><label>Sup Open</label><input id="ecSSup" type="number" value="0" /></div>
            <div class="abr-field"><label>Sup Rec</label><input id="ecRSup" type="number" value="0" /></div>
            <div class="abr-field"><label>Sup Cons</label><input id="ecCSup" type="number" value="0" /></div>
            <div class="abr-field" style="grid-column:span 2;"><label>Remarks</label><input id="ecRemarks" type="text" /></div>
          </div>
          <div class="row">
            <button type="button" id="ecSaveBtn">💾 Save Ec-2(m)</button>
            <button type="button" class="ghost" id="ecCancelBtn">✖ Cancel</button>
            <button type="button" class="secondary" id="ecPrintBtn">🖨️ Print Official Ec-2(m)</button>
          </div>
        </div>
        <div id="abrEc2mSheet" class="abr-sheet"></div>
      </div>
    </div>
  `;

  const setErr = (m) => {
    container.querySelector("#abrErr").textContent = m || "";
    if (m) container.querySelector("#abrOk").textContent = "";
  };
  const setOk = (m) => {
    container.querySelector("#abrOk").textContent = m || "";
    if (m) container.querySelector("#abrErr").textContent = "";
  };

  function setActiveTab(tab) {
    container.querySelectorAll("[data-abr-tab]").forEach((b) => b.classList.toggle("active", b.dataset.abrTab === tab));
    container.querySelector("#abrTabChief").classList.toggle("hidden", tab !== "chief");
    container.querySelector("#abrTabCentre").classList.toggle("hidden", tab !== "centre");
    container.querySelector("#abrTabEc2m").classList.toggle("hidden", tab !== "ec2m");
  }

  function updateMemoKpis() {
    const shifts = cache.memoShifts || [];
    const app = shifts.reduce((s, x) => s + (x.appeared || 0), 0);
    const ext = shifts.reduce((s, x) => s + (x.extra || 0), 0);
    const cons = shifts.reduce((s, x) => s + (x.consumed || 0), 0);
    container.querySelector("#abrKpiShifts").textContent = String(shifts.length);
    container.querySelector("#abrKpiApp").textContent = String(app);
    container.querySelector("#abrKpiExt").textContent = String(ext);
    container.querySelector("#abrKpiCons").textContent = String(cons);
  }

  function renderBatches() {
    const tb = container.querySelector("#batchTableBody");
    if (!cache.batches.length) {
      tb.innerHTML = `<tr><td colspan="6" style="color:#64748b;">Koi receipt batch nahi hai.</td></tr>`;
      return;
    }
    tb.innerHTML = cache.batches.map(({ key, row }) => `
      <tr>
        <td>${esc(row.date || "")}</td>
        <td>${esc(row.shift || "")}</td>
        <td><b>${Number(row.qty) || 0}</b></td>
        <td>${esc(row.challanRef || "")}</td>
        <td>${esc(row.serialRange || "")}</td>
        <td>
          <button type="button" class="ghost" data-batch-edit="${esc(key)}">Edit</button>
          <button type="button" class="ghost" data-batch-del="${esc(key)}">Del</button>
        </td>
      </tr>
    `).join("");
  }

  function renderChief() {
    const el = container.querySelector("#abrChiefSheet");
    const rowsHtml = cache.chief.length
      ? cache.chief.map(({ key, row }) => {
          const openA = Number(row["Opening (A)"] ?? row.openingA ?? 0) || 0;
          const recB = Number(row["Received (B)"] ?? row.receivedB ?? 0) || 0;
          const tot = openA + recB;
          const iss = Number(row["Issued Qty"] ?? row.issuedQty ?? 0) || 0;
          const dmg = Number(row["Damaged Qty"] ?? row.damagedQty ?? 0) || 0;
          const bal = tot - iss - dmg;
          return `
            <tr>
              <td>${esc(row["Date/Entry No"] ?? row.entryNo ?? "")}</td>
              <td>${openA}</td><td>${recB}</td><td>${esc(row["Challan/Ref"] ?? "")}</td>
              <td><b>${tot}</b></td><td>${esc(row["Centre No"] ?? "")}</td><td>${iss}</td>
              <td style="text-align:left;">${esc(row["Issued Serial Nos"] ?? "")}</td>
              <td>${dmg}</td><td><b>${bal}</b></td>
              <td class="no-export">
                <button type="button" class="ghost" data-chf-edit="${esc(key)}">Edit</button>
                <button type="button" class="ghost" data-chf-del="${esc(key)}">Del</button>
              </td>
            </tr>
          `;
        }).join("")
      : `<tr><td colspan="11" style="color:#64748b;">No entries yet.</td></tr>`;

    el.innerHTML = `
      <div style="text-align:center;font-weight:700;margin-bottom:6px;">
        MAHARSHI DAYANAND UNIVERSITY, ROHTAK — Superintendent-in-Chief Register (36 Pages)
      </div>
      <table>
        <thead>
          <tr>
            <th>Date/Entry</th><th>Open(A)</th><th>Rec(B)</th><th>Ref</th><th>Total</th>
            <th>Centre</th><th>Issued</th><th>Serials</th><th>Dmg</th><th>Closing</th><th class="no-export">Action</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    `;
  }

  function renderCentre() {
    const el = container.querySelector("#abrCentreSheet");
    let totCons = 0;
    let lastBal = 0;
    const rowsHtml = cache.centre.length
      ? cache.centre.map(({ key, row }) => {
          const openS = Number(row["Opening Stock"] ?? row.openingStock ?? 0) || 0;
          const recS = Number(row["Received"] ?? row.received ?? 0) || 0;
          const totS = openS + recS;
          const appS = Number(row["Appeared"] ?? row.appeared ?? 0) || 0;
          const consS = Number(row["Consumed"] ?? row.consumed ?? 0) || 0;
          const dmgS = parseNumericFromText(row["Damaged Qty & Serials"] ?? row.damagedQty ?? 0);
          const retS = parseNumericFromText(row["Returned Qty & Serials"] ?? row.returnedQty ?? 0);
          const balS = totS - consS - dmgS - retS;
          totCons += consS;
          lastBal = balS;
          return `
            <tr>
              <td>${esc(row["Date_Session_Entry"] ?? row.entryLabel ?? "")}</td>
              <td>${openS}</td><td>${recS}</td><td>${esc(row["Chief Folio_Entry"] ?? "")}</td>
              <td><b>${totS}</b></td><td>${appS}</td><td><b>${consS}</b></td>
              <td style="text-align:left;">${esc(row["Sr No Range"] ?? "")}</td>
              <td>${esc(row["Damaged Qty & Serials"] ?? "0")}</td>
              <td><b>${balS}</b></td><td>${esc(row["Returned Qty & Serials"] ?? "")}</td>
              <td class="no-export">
                <button type="button" class="ghost" data-ctr-edit="${esc(key)}">Edit</button>
                <button type="button" class="ghost" data-ctr-del="${esc(key)}">Del</button>
              </td>
            </tr>
          `;
        }).join("")
      : `<tr><td colspan="12" style="color:#64748b;">No entries yet.</td></tr>`;

    el.innerHTML = `
      <div style="text-align:center;font-weight:700;margin-bottom:4px;">
        MAHARSHI DAYANAND UNIVERSITY, ROHTAK — Centre Superintendent Register (36 Pages)
      </div>
      <div class="small" style="display:flex;justify-content:space-between;margin-bottom:6px;">
        <span><b>Institution:</b> ${esc(collegeTitle)}</span>
        <span><b>Centre No.:</b> ${esc(centreCode)}</span>
        <span><b>Total Consumed:</b> ${totCons} | <b>Closing:</b> ${lastBal}</span>
      </div>
      <table>
        <thead>
          <tr>
            <th>Date/Session</th><th>Open</th><th>Rec.</th><th>Ref</th><th>Total</th>
            <th>App.</th><th>Cons.</th><th>Range</th><th>Dmg</th><th>Closing</th><th>Ret.</th><th class="no-export">Action</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    `;
  }

  function renderEc2m() {
    const el = container.querySelector("#abrEc2mSheet");
    const latestEntry = cache.ec2m[cache.ec2m.length - 1];
    const r = latestEntry?.row || {};
    const s36 = Number(r.Stock_36 || 0), r36 = Number(r.Rec_36 || 0), c36 = Number(r.Cons_36 || 0), t36 = Number(r.Trans_36 || 0), d36 = Number(r.Dmg_36 || 0);
    const b36 = (s36 + r36) - c36 - t36 - d36;
    const s40 = Number(r.Stock_40 || 0), r40 = Number(r.Rec_40 || 0), c40 = Number(r.Cons_40 || 0), b40 = (s40 + r40) - c40;
    const sSup = Number(r.Stock_Sup || 0), rSup = Number(r.Rec_Sup || 0), cSup = Number(r.Cons_Sup || 0), bSup = (sSup + rSup) - cSup;

    // Build Daily Account table directly from Centre Register (sorted Date asc, Morning before Evening)
    const dailyEntries = cache.centre
      .map(({ key, row }) => {
        const label = String(row["Date_Session_Entry"] ?? row.entryLabel ?? "");
        const parts = label.split("/");
        const date = normDateISO(parts[0] || row.date || "");
        const shift = normShift(parts[1] || row.shift || "Morning");
        return { key, row, date, shift };
      })
      .filter((x) => x.date)
      .sort((a, b) => {
        if (a.date !== b.date) return a.date.localeCompare(b.date);
        return shiftRank(a.shift) - shiftRank(b.shift);
      });

    let runBal36 = s36 || (cache.centre.length ? (Number(cache.centre[0].row["Opening Stock"] ?? 0) || 0) : 0);
    let sumApp = 0, sum36 = 0;

    const dailyRowsHtml = dailyEntries.length
      ? dailyEntries.map(({ key, row, date, shift }) => {
          const recS = Number(row["Received"] ?? row.received ?? 0) || 0;
          const appS = Number(row["Appeared"] ?? row.appeared ?? 0) || 0;
          const consS = Number(row["Consumed"] ?? row.consumed ?? 0) || 0;
          const dmgS = parseNumericFromText(row["Damaged Qty & Serials"] ?? row.damagedQty ?? 0);
          const retS = parseNumericFromText(row["Returned Qty & Serials"] ?? row.returnedQty ?? 0);

          runBal36 = (runBal36 + recS) - consS - dmgS - retS;
          sumApp += appS;
          sum36 += consS;

          return `
            <tr>
              <td>${esc(date)}</td>
              <td>${esc(shift)}</td>
              <td>${appS}</td>
              <td>${consS} / ${runBal36}</td>
              <td>0 / 0</td>
              <td>0 / 0</td>
              <td>${esc(row["Chief Folio_Entry"] ?? "")}</td>
              <td style="text-align:left;">${esc(row["Returned Qty & Serials"] ?? "")}</td>
              <td class="no-export">
                <button type="button" class="ghost" data-ctr-edit="${esc(key)}">Edit</button>
                <button type="button" class="ghost" data-ctr-del="${esc(key)}">Del</button>
              </td>
            </tr>
          `;
        }).join("")
      : `<tr><td colspan="9" style="color:#64748b;">Centre Register mein koi daily entry nahi mili.</td></tr>`;

    const dailyTotalHtml = dailyEntries.length
      ? `
        <tr style="font-weight:700;background:#f1f5f9;">
          <td colspan="2">Grand Total ..........</td>
          <td>${sumApp}</td>
          <td>${sum36} / ${runBal36}</td>
          <td>0 / 0</td>
          <td>0 / 0</td>
          <td colspan="2"></td>
          <td class="no-export"></td>
        </tr>
      `
      : "";

    const listRows = cache.ec2m.map(({ key, row }) => `
      <tr>
        <td>${esc(row.Session || "")}</td>
        <td>${Number(row.Stock_36 || 0)}</td><td>${Number(row.Cons_36 || 0)}</td><td><b>${Number(row.Bal_36 || 0)}</b></td>
        <td style="text-align:left;">${esc(row.Remarks || "")}</td>
        <td class="no-export">
          <button type="button" class="ghost" data-ec-edit="${esc(key)}">Edit</button>
          <button type="button" class="ghost" data-ec-del="${esc(key)}">Del</button>
        </td>
      </tr>
    `).join("") || `<tr><td colspan="6" style="color:#64748b;">No Ec-2(m) saved yet.</td></tr>`;

    const station = r.Station || container.querySelector("#ecStation")?.value || "Sampla (Rohtak)";
    const building = r.Building || container.querySelector("#ecBuilding")?.value || collegeTitle;
    const session = r.Session || container.querySelector("#ecSession")?.value || "Dec 2026";

    el.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:baseline;font-weight:700;margin-bottom:4px;">
        <span>Ec-2(m)</span>
        <span style="font-size:15px;">MAHARSHI DAYANAND UNIVERSITY</span>
        <span>Session: ${esc(session)}</span>
      </div>
      <div class="ec-note">
        <b>Note:</b> One copy each of this performa duly filled in should be sent to the Supdt-in-chief and Deputy/Asstt. Registrar (Conduct) after the termination of the examination and one copy be sent to the C.A.O. along with the bill. The fourth copy should be retained by the Superintendent for his record.
      </div>
      <div style="text-align:center;font-weight:700;margin:6px 0 4px 0;font-size:13px;">
        STATEMENT showing disposal of blank answer-books at Examination Centre No. <u>&nbsp;${esc(centreCode)}&nbsp;</u>
      </div>
      <div style="display:flex;justify-content:space-between;margin-bottom:6px;font-size:12px;">
        <span><b>Station</b> <u>&nbsp;${esc(station)}&nbsp;</u></span>
        <span><b>Building</b> <u>&nbsp;${esc(building)}&nbsp;</u></span>
      </div>

      <div class="ec-inst">
        <div style="text-align:center;font-weight:700;text-decoration:underline;margin-bottom:2px;">SPECIAL INSTRUCTION TO THE SUPERINTENDENT</div>
        <ol>
          <li>Blank Answer-books and Continuation-Sheets are meant for use by the examiners and not for any other purpose.</li>
          <li>The stocks taken from the institution must be considered as part of opening balances and entered in the "balance" column provided in the statement below after actual counting.</li>
          <li>Before handing over charge of the surplus stock to the Head of the institution after the termination of the examination it is essential to see that figures of opening balance should tally with total consumption plus balance in hand of each kind of stock.</li>
          <li>The damaged and spoiled stock should be sent to this office in the packet meant for office Deputy/Asstt. Registrar (Conduct) under all circumstances. The detail of such stock should be shown separately on the back of this form. Such stock should not be included in the consumption.</li>
          <li>Answer-books/Continuation-sheets for Practical Examination should in no case be issued by the Superintendent. The Practical Examiner will get his/her requirements direct from the Head of the Institution concerned.</li>
          <li>Entries made in all columns of this statement must be TOTALLED carefully. In case of discrepancy in this performa the payment of the Superintendent will be withheld.</li>
          <li>Blank answer-books in no case be unstitched and used as Continuation-sheets. In case the Superintendent runs short of continuation-sheets he/she must collect his/her requirements from the Head of the Institution nearby centre or any other local institution.</li>
          <li>The number of answer-books category-wise, either collected or transferred from/to the other institution must specifically mentioned in this proforma giving the name of such institution/s.</li>
        </ol>
      </div>

      <table style="margin-top:10px;">
        <thead>
          <tr>
            <th rowspan="2">Date</th>
            <th rowspan="2">Session</th>
            <th rowspan="2">No. of candidates actually appeared</th>
            <th colspan="3">DAILY ACCOUNT</th>
            <th rowspan="2">Name of the institution from/to which collected &amp; transferred</th>
            <th rowspan="2">Remarks</th>
            <th rowspan="2" class="no-export">Action</th>
          </tr>
          <tr>
            <th>Secrecy Answer-books (36 pages)<br/>Consumption/Balance</th>
            <th>Secrecy Answer-books (40 pages)<br/>Consumption/Balance</th>
            <th>Supplementary Answer-books<br/>Consumption/Balance</th>
          </tr>
        </thead>
        <tbody>${dailyRowsHtml}${dailyTotalHtml}</tbody>
      </table>

      <div style="font-size:11px;margin-top:10px;line-height:1.45;text-align:left;">
        <div>The above balance of stock have been re-deposited with the Principal of the College <u>&nbsp;${esc(building)}&nbsp;</u>.</div>
        <div>Certified that the opening balance and subsequent supply shown above is correct and that the charge of the above noted balance has been received by me.</div>
      </div>

      <div class="ec-signs">
        <div>_______________________<br/>Superintendent<br/>Exam. Centre No. ${esc(centreCode)}</div>
        <div>_______________________<br/>Principal<br/>${esc(building)}</div>
        <div>Seal of the institution</div>
      </div>

      <div class="ec-note" style="margin-top:12px;">
        <b>IMPORTANT:-</b> The Superintendent is requested to make entries of total consumption in the Account Register of Blank Answer-books maintained at the institution strike out the balances of each kind in the same register and intimate to this office the total stocks of all kinds lying at the institution according to the entries made in the Register, in the statement given below.<br/>
        Where at any place there is more than one centre in the same building the statement noted below should be left blank. This does not, however, absolve them of the responsibility in making individual entries in the Account Register, and sending the consumption report on the above prescribed form in each case as required under rules.
      </div>

      <table style="margin-top:8px;">
        <thead>
          <tr>
            <th style="text-align:left;">Particulars</th>
            <th>Non-Secrecy Answer books (36 pages)</th>
            <th>Secrecy Answer books (40 pages)</th>
            <th>Supplementary Answer-books or Continuation Sheets</th>
            <th>Remarks</th>
          </tr>
        </thead>
        <tbody>
          <tr><td style="text-align:left;">1. Total stock lying the institution before the commencement of the Examination.</td><td>${s36}</td><td>${s40}</td><td>${sSup}</td><td rowspan="7">${esc(r.Remarks || "")}</td></tr>
          <tr><td style="text-align:left;">2. Stock received, if any, during the course of the Examination by transfer from........... College.</td><td>${r36}</td><td>${r40}</td><td>${rSup}</td></tr>
          <tr><td style="text-align:left;"><b>3. Total...............................</b></td><td><b>${s36 + r36}</b></td><td><b>${s40 + r40}</b></td><td><b>${sSup + rSup}</b></td></tr>
          <tr><td style="text-align:left;">4. Consumed at the above Examination.</td><td>${c36}</td><td>${c40}</td><td>${cSup}</td></tr>
          <tr><td style="text-align:left;">5. Transferred during the course of Examination if any, to ....... College.</td><td>${t36}</td><td>0</td><td>0</td></tr>
          <tr><td style="text-align:left;">6. Damaged and spoiled stocks sent to the University Office.</td><td>${d36}</td><td>0</td><td>0</td></tr>
          <tr><td style="text-align:left;"><b>7. BALANCE</b></td><td><b>${b36}</b></td><td><b>${b40}</b></td><td><b>${bSup}</b></td></tr>
        </tbody>
      </table>

      <div class="ec-signs" style="margin-top:34px;">
        <div>_______________________<br/>Asstt. Supdt. (Clerk)<br/>Exam. Centre ${esc(centreCode)}</div>
        <div>_______________________<br/>Superintendent<br/>Exam. Centre ${esc(centreCode)}</div>
        <div>_______________________<br/>Principal<br/>${esc(building)}</div>
      </div>

      <table class="no-export" style="margin-top:12px;">
        <thead><tr><th>Session</th><th>36p Open</th><th>36p Cons</th><th>36p Bal</th><th>Remarks</th><th class="no-export">Action</th></tr></thead>
        <tbody>${listRows}</tbody>
      </table>
    `;
  }

  async function loadAll() {
    setErr("");
    const [memoSnap, memosDirectSnap, chfSnap, ctrSnap, ecSnap, batchSnap, booksSnap] = await Promise.all([
      get(ref(rtdb, paths.memo)).catch(() => null),
      get(ref(rtdb, paths.memosDirect)).catch(() => null),
      get(ref(rtdb, paths.chief)).catch(() => null),
      get(ref(rtdb, paths.centre)).catch(() => null),
      get(ref(rtdb, paths.ec2m)).catch(() => null),
      get(ref(rtdb, paths.batches)).catch(() => null),
      get(ref(rtdb, paths.answerBooks)).catch(() => null)
    ]);

    const memoStatesRaw = memoSnap?.exists() ? memoSnap.val() : null;
    const memosDirectRaw = memosDirectSnap?.exists() ? memosDirectSnap.val() : null;
    const stateShifts = memoStatesRaw ? computeMemoShiftTotals(memoStatesRaw, userKey, true) : [];
    const directShifts = memosDirectRaw ? computeMemoShiftTotals(memosDirectRaw, userKey, true) : [];

    const mergedShiftMap = {};
    stateShifts.forEach((s) => { mergedShiftMap[`${s.date}||${s.shift}`] = s; });
    directShifts.forEach((s) => { mergedShiftMap[`${s.date}||${s.shift}`] = s; });
    let shifts = Object.keys(mergedShiftMap)
      .sort((a, b) => {
        const [da, sa] = a.split("||");
        const [db, sb] = b.split("||");
        if (da !== db) return da.localeCompare(db);
        return shiftRank(sa) - shiftRank(sb);
      })
      .map((k) => mergedShiftMap[k]);
    let source = directShifts.length ? "memos+memoStates" : "memoStates";

    if (!shifts.length && booksSnap?.exists()) {
      shifts = buildFallbackShiftsFromAnswerBooks(booksSnap.val());
      if (shifts.length) source = "answerBooks";
    }

    cache.memoShifts = shifts;
    cache.memoSource = source;

    cache.rawChief = chfSnap?.exists() ? chfSnap.val() : {};
    cache.rawCentre = ctrSnap?.exists() ? ctrSnap.val() : {};
    cache.rawEc2m = ecSnap?.exists() ? ecSnap.val() : {};
    cache.rawBatches = batchSnap?.exists() ? batchSnap.val() : {};

    cache.chief = mapToEntries(cache.rawChief, userKey, true);
    cache.centre = mapToEntries(cache.rawCentre, userKey, true);
    cache.ec2m = mapToEntries(cache.rawEc2m, userKey, true);
    cache.batches = mapToEntries(cache.rawBatches, userKey, true);

    updateMemoKpis();
    renderBatches();
    renderChief();
    renderCentre();
    renderEc2m();

    if (!cache.memoShifts.length) {
      setErr("Memos mein koi saved attendance nahi mili.");
    } else {
      setOk(`Loaded ${cache.memoShifts.length} shifts from ${source}, ${cache.centre.length} centre rows, ${cache.batches.length} batches.`);
    }
  }

  function pullSelectedMemoShiftIntoCentre() {
    const dt = normDateISO(container.querySelector("#ctrDate").value);
    const sh = normShift(container.querySelector("#ctrShift").value);
    const match = cache.memoShifts.find((s) => s.date === dt && s.shift === sh);
    if (!match) return setErr(`Memo mein ${dt} (${sh}) ka record nahi mila.`);
    container.querySelector("#ctrApp").value = match.appeared;
    container.querySelector("#ctrCons").value = match.consumed;
    container.querySelector("#ctrRetSer").value = match.extraRolls.length ? `Extra: ${match.extraRolls.join(", ")}` : "";
    setOk(`Pulled from Memo: ${dt} ${sh} -> Appeared ${match.appeared}, Consumed ${match.consumed}.`);
  }

  function carryForwardOpening() {
    if (!cache.centre.length) return setErr("Carry-forward ke liye Centre Register mein pehle entry honi chahiye.");
    const last = cache.centre[cache.centre.length - 1].row;
    const openS = Number(last["Opening Stock"] ?? last.openingStock ?? 0) || 0;
    const recS = Number(last["Received"] ?? last.received ?? 0) || 0;
    const consS = Number(last["Consumed"] ?? last.consumed ?? 0) || 0;
    const dmgS = parseNumericFromText(last["Damaged Qty & Serials"] ?? 0);
    const bal = (openS + recS) - consS - dmgS;
    container.querySelector("#ctrOpen").value = bal;
    setOk(`Carry-forward Opening set to ${bal}.`);
  }

  function autoFillEc2m() {
    let open36 = cache.centre.length ? (Number(cache.centre[0].row["Opening Stock"] ?? 0) || 0) : 0;
    let rec36 = 0, cons36 = 0, dmg36 = 0;
    cache.centre.forEach(({ row }) => {
      rec36 += Number(row["Received"] ?? 0) || 0;
      cons36 += Number(row["Consumed"] ?? 0) || 0;
      dmg36 += parseNumericFromText(row["Damaged Qty & Serials"] ?? 0);
    });
    if (!cache.centre.length && cache.memoShifts.length) {
      cons36 = cache.memoShifts.reduce((s, x) => s + (x.consumed || 0), 0);
    }
    container.querySelector("#ecS36").value = open36;
    container.querySelector("#ecR36").value = rec36;
    container.querySelector("#ecC36").value = cons36;
    container.querySelector("#ecD36").value = dmg36;
    setOk(`Auto-filled Ec-2(m): Open ${open36}, Rec ${rec36}, Cons ${cons36}, Dmg ${dmg36}.`);
  }

  async function autoSyncFromMemoAndBatches() {
    if (!cache.memoShifts.length) return setErr("Memos mein koi saved attendance nahi mili.");
    setErr("");
    const recByShift = {};
    let totalRec = 0;
    cache.batches.forEach(({ row }) => {
      const key = `${normDateISO(row.date)} / ${normShift(row.shift)}`;
      recByShift[key] = (recByShift[key] || 0) + (Number(row.qty) || 0);
      totalRec += Number(row.qty) || 0;
    });

    const firstRow = cache.centre[0]?.row;
    let runningOpen = firstRow ? (Number(firstRow["Opening Stock"] ?? 0) || 0) : 0;
    const bookRegPayload = {};
    const answerBooksPayload = {};
    let totalCons = 0;

    cache.memoShifts.forEach((sm, idx) => {
      const label = `${sm.date} / ${sm.shift}`;
      const recQty = recByShift[label] || 0;
      const totalStock = runningOpen + recQty;
      const cons = sm.consumed || 0;
      const bal = totalStock - cons;
      totalCons += cons;
      const k = `bookRegister_${idx + 1}`;
      bookRegPayload[k] = {
        Username: userRaw,
        Session: container.querySelector("#ctrSession").value || "Dec 2026",
        Institution: collegeTitle,
        "Centre No": centreCode,
        "Folio No": container.querySelector("#ctrFolio").value || "01",
        "Date_Session_Entry": label,
        "Opening Stock": runningOpen,
        Received: recQty,
        "Chief Folio_Entry": recQty > 0 ? `+${recQty}` : "",
        "Total Stock": totalStock,
        Appeared: sm.appeared || 0,
        Consumed: cons,
        "Sr No Range": "",
        "Damaged Qty & Serials": 0,
        "Closing Balance": bal,
        "Returned Qty & Serials": sm.extraRolls.length ? `Extra: ${sm.extraRolls.join(", ")}` : "",
        "Updated At": nowStamp()
      };
      answerBooksPayload[`answerBooks_${idx + 1}`] = {
        Username: userRaw,
        "Exam Date": sm.date,
        Shift: sm.shift,
        "Present Students (Base Sheets)": sm.appeared || 0,
        "Extra Sheets (UMC 2nd)": sm.extra || 0,
        "Total Sheets Consumed": cons,
        "Extra Sheet Roll Nos": sm.extraRolls.join(", "),
        "Updated At": nowStamp()
      };
      runningOpen = bal;
    });

    const baseOpen = cache.centre.length ? (Number(cache.centre[0].row["Opening Stock"] ?? 0) || 0) : 0;
    const ecPayload = {
      ec2m_1: {
        Username: userRaw,
        "Centre No": centreCode,
        Station: container.querySelector("#ecStation").value || "Sampla (Rohtak)",
        Building: container.querySelector("#ecBuilding").value || collegeTitle,
        Session: container.querySelector("#ecSession").value || "Dec 2026",
        Stock_36: baseOpen,
        Rec_36: totalRec,
        Cons_36: totalCons,
        Trans_36: 0,
        Dmg_36: 0,
        Bal_36: (baseOpen + totalRec) - totalCons,
        Stock_40: 0, Rec_40: 0, Cons_40: 0, Trans_40: 0, Dmg_40: 0, Bal_40: 0,
        Stock_Sup: 0, Rec_Sup: 0, Cons_Sup: 0, Trans_Sup: 0, Dmg_Sup: 0, Bal_Sup: 0,
        Remarks: `Auto-synced from ${cache.memoSource} (${cache.memoShifts.length} shifts) & Batches (${cache.batches.length})`,
        "Updated At": nowStamp()
      }
    };

    await Promise.all([
      set(ref(rtdb, paths.centre), bookRegPayload),
      set(ref(rtdb, paths.answerBooks), answerBooksPayload),
      set(ref(rtdb, paths.ec2m), ecPayload)
    ]);

    await loadAll();
    setOk(`Auto-Sync complete: ${cache.memoShifts.length} shifts synced (Total Consumed: ${totalCons}).`);
  }

  function printSheet(title, innerHtml, landscape = true) {
    const w = window.open("", "_blank");
    w.document.write(`<!DOCTYPE html><html><head><title>${esc(title)}</title><style>
      @page{size:A4 ${landscape ? "landscape" : "portrait"};margin:8mm;}
      body{font-family:"Times New Roman",serif;color:#000;}
      table{width:100%;border-collapse:collapse;font-size:11px;text-align:center;}
      th,td{border:1px solid #000;padding:4px 5px;}
      .ec-note { font-size: 11px; line-height: 1.4; text-align: left; margin: 6px 0; }
      .ec-inst { font-size: 10.5px; line-height: 1.35; text-align: left; margin: 8px 0 0 0; }
      .ec-inst ol { margin: 4px 0 0 18px; padding: 0; }
      .ec-inst li { margin-bottom: 2px; }
      .ec-signs { display: flex !important; justify-content: space-between !important; align-items: flex-end !important; margin-top: 38px !important; font-size: 11.5px !important; font-weight: 700 !important; text-align: center !important; page-break-inside: avoid; break-inside: avoid; }
      .ec-signs > div { width: 31%; text-align: center; }
      tr { page-break-inside: avoid; break-inside: avoid; }
      button, .no-export, th.no-export, td.no-export { display: none !important; }
    </style></head><body>${innerHtml}<script>setTimeout(()=>window.print(),300)<\/script></body></html>`);
    w.document.close();
  }

  function exportExcel() {
    if (typeof window.XLSX === "undefined") return setErr("XLSX library load nahi hui.");
    const XLSX = window.XLSX;
    const wb = XLSX.utils.book_new();

    const memoAoa = [["Date", "Shift", "Appeared (P)", "Absent (A)", "UMC", "Extra Sheets", "Consumed", "Extra Rolls"]];
    cache.memoShifts.forEach((s) => memoAoa.push([s.date, s.shift, s.appeared, s.absent, s.umc, s.extra, s.consumed, s.extraRolls.join(", ")]));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(memoAoa), "Memo_Shift_Totals");

    const ctrAoa = [["Date_Session_Entry", "Opening", "Received", "Appeared", "Consumed", "Closing"]];
    cache.centre.forEach(({ row }) => ctrAoa.push([row.Date_Session_Entry || "", row["Opening Stock"] || 0, row.Received || 0, row.Appeared || 0, row.Consumed || 0, row["Closing Balance"] || 0]));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(ctrAoa), "Centre_Register");

    // Official Ec-2(m) sheet without Action column
    const latestEntry = cache.ec2m[cache.ec2m.length - 1];
    const r = latestEntry?.row || {};
    const station = r.Station || container.querySelector("#ecStation")?.value || "Sampla (Rohtak)";
    const building = r.Building || container.querySelector("#ecBuilding")?.value || collegeTitle;
    const session = r.Session || container.querySelector("#ecSession")?.value || "Dec 2026";
    const s36 = Number(r.Stock_36 || 0), r36 = Number(r.Rec_36 || 0), c36 = Number(r.Cons_36 || 0), t36 = Number(r.Trans_36 || 0), d36 = Number(r.Dmg_36 || 0);
    const b36 = (s36 + r36) - c36 - t36 - d36;
    const s40 = Number(r.Stock_40 || 0), r40 = Number(r.Rec_40 || 0), c40 = Number(r.Cons_40 || 0), b40 = (s40 + r40) - c40;
    const sSup = Number(r.Stock_Sup || 0), rSup = Number(r.Rec_Sup || 0), cSup = Number(r.Cons_Sup || 0), bSup = (sSup + rSup) - cSup;

    const ecAoa = [
      ["Ec-2(m)", "MAHARSHI DAYANAND UNIVERSITY", "", "", "", "", "", `Session: ${session}`],
      ["Note: One copy each of this performa duly filled in should be sent to the Supdt-in-chief and Deputy/Asstt. Registrar (Conduct) after the termination of the examination and one copy be sent to the C.A.O. along with the bill. The fourth copy should be retained by the Superintendent for his record."],
      [`STATEMENT showing disposal of blank answer-books at Examination Centre No. ${centreCode}`],
      [`Station: ${station}`, "", "", "", `Building: ${building}`],
      ["Date", "Session", "No. of candidates actually appeared", "Secrecy Answer-books (36 pages) Consumption/Balance", "Secrecy Answer-books (40 pages) Consumption/Balance", "Supplementary Answer-books Consumption/Balance", "Name of the institution from/to which collected & transferred", "Remarks"]
    ];

    const dailyEntries = cache.centre
      .map(({ row }) => {
        const label = String(row["Date_Session_Entry"] ?? row.entryLabel ?? "");
        const parts = label.split("/");
        const date = normDateISO(parts[0] || row.date || "");
        const shift = normShift(parts[1] || row.shift || "Morning");
        return { row, date, shift };
      })
      .filter((x) => x.date)
      .sort((a, b) => a.date !== b.date ? a.date.localeCompare(b.date) : shiftRank(a.shift) - shiftRank(b.shift));

    let runBal36 = s36 || (cache.centre.length ? (Number(cache.centre[0].row["Opening Stock"] ?? 0) || 0) : 0);
    let sumApp = 0, sum36 = 0;
    dailyEntries.forEach(({ row, date, shift }) => {
      const recS = Number(row["Received"] ?? row.received ?? 0) || 0;
      const appS = Number(row["Appeared"] ?? row.appeared ?? 0) || 0;
      const consS = Number(row["Consumed"] ?? row.consumed ?? 0) || 0;
      const dmgS = parseNumericFromText(row["Damaged Qty & Serials"] ?? row.damagedQty ?? 0);
      const retS = parseNumericFromText(row["Returned Qty & Serials"] ?? row.returnedQty ?? 0);
      runBal36 = (runBal36 + recS) - consS - dmgS - retS;
      sumApp += appS;
      sum36 += consS;
      ecAoa.push([date, shift, appS, `${consS} / ${runBal36}`, "0 / 0", "0 / 0", row["Chief Folio_Entry"] ?? "", row["Returned Qty & Serials"] ?? ""]);
    });

    ecAoa.push(["Grand Total ..........", "", sumApp, `${sum36} / ${runBal36}`, "0 / 0", "0 / 0", "", ""]);
    ecAoa.push([]);
    ecAoa.push(["Particulars", "Non-Secrecy Answer books (36 pages)", "Secrecy Answer books (40 pages)", "Supplementary Answer-books or Continuation Sheets", "Remarks"]);
    ecAoa.push(["1. Total stock lying the institution before the commencement of the Examination.", s36, s40, sSup, r.Remarks || ""]);
    ecAoa.push(["2. Stock received, if any, during the course of the Examination by transfer from........... College.", r36, r40, rSup, ""]);
    ecAoa.push(["3. Total...............................", s36 + r36, s40 + r40, sSup + rSup, ""]);
    ecAoa.push(["4. Consumed at the above Examination.", c36, c40, cSup, ""]);
    ecAoa.push(["5. Transferred during the course of Examination if any, to ....... College.", t36, 0, 0, ""]);
    ecAoa.push(["6. Damaged and spoiled stocks sent to the University Office.", d36, 0, 0, ""]);
    ecAoa.push(["7. BALANCE", b36, b40, bSup, ""]);

    const wsEc = XLSX.utils.aoa_to_sheet(ecAoa);
    wsEc["!cols"] = [{ wch: 14 }, { wch: 10 }, { wch: 18 }, { wch: 24 }, { wch: 24 }, { wch: 24 }, { wch: 26 }, { wch: 22 }];
    XLSX.utils.book_append_sheet(wb, wsEc, "Ec-2(m)");

    XLSX.writeFile(wb, `Answer_Book_Register_${centreCode}.xlsx`);
  }

  container.querySelectorAll("[data-abr-tab]").forEach((btn) => btn.addEventListener("click", () => setActiveTab(btn.dataset.abrTab)));
  container.querySelector("#abrRefreshBtn").addEventListener("click", () => loadAll().catch((e) => setErr(e.message)));
  container.querySelector("#abrSyncMemoBtn").addEventListener("click", () => autoSyncFromMemoAndBatches().catch((e) => setErr(e.message)));
  container.querySelector("#abrExcelBtn").addEventListener("click", exportExcel);
  container.querySelector("#abrToggleBatchBtn").addEventListener("click", () => container.querySelector("#abrBatchBox").classList.toggle("hidden"));

  container.querySelector("#ctrFromMemoBtn").addEventListener("click", pullSelectedMemoShiftIntoCentre);
  container.querySelector("#ctrCarryBtn").addEventListener("click", carryForwardOpening);
  container.querySelector("#ecAutoBtn").addEventListener("click", autoFillEc2m);

  container.querySelector("#chfPrintBtn").addEventListener("click", () => printSheet("Chief Register", container.querySelector("#abrChiefSheet").innerHTML, true));
  container.querySelector("#ctrPrintBtn").addEventListener("click", () => printSheet("Centre Register", container.querySelector("#abrCentreSheet").innerHTML, true));
  container.querySelector("#ecPrintBtn").addEventListener("click", () => printSheet("Ec-2(m)", container.querySelector("#abrEc2mSheet").innerHTML, false));

  container.querySelector("#batchSaveBtn").addEventListener("click", async () => {
    const dt = normDateISO(container.querySelector("#batchDate").value);
    const qty = Number(container.querySelector("#batchQty").value) || 0;
    if (!dt || qty <= 0) return setErr("Valid Date aur Qty (>0) dalein.");
    const editKey = container.querySelector("#batchEditKey").value;
    const key = editKey || nextKey(cache.rawBatches, "batch");
    await set(ref(rtdb, `${paths.batches}/${key}`), {
      Username: userRaw,
      date: dt,
      shift: normShift(container.querySelector("#batchShift").value),
      qty,
      challanRef: container.querySelector("#batchRef").value.trim(),
      serialRange: container.querySelector("#batchSerial").value.trim(),
      updatedAt: nowStamp()
    });
    container.querySelector("#batchEditKey").value = "";
    container.querySelector("#batchModeBadge").textContent = "New Batch";
    await loadAll();
    setOk("Receipt batch saved.");
  });
  container.querySelector("#batchCancelBtn").addEventListener("click", () => {
    container.querySelector("#batchEditKey").value = "";
    container.querySelector("#batchModeBadge").textContent = "New Batch";
  });

  container.querySelector("#chfSaveBtn").addEventListener("click", async () => {
    const editKey = container.querySelector("#chfEditKey").value;
    const key = editKey || nextKey(cache.rawChief, "chiefRegister");
    await set(ref(rtdb, `${paths.chief}/${key}`), {
      Username: userRaw,
      Session: container.querySelector("#chfSession").value.trim(),
      "Folio No": container.querySelector("#chfFolio").value.trim(),
      "Date/Entry No": container.querySelector("#chfEntry").value.trim(),
      "Opening (A)": Number(container.querySelector("#chfOpenA").value) || 0,
      "Received (B)": Number(container.querySelector("#chfRecB").value) || 0,
      "Challan/Ref": container.querySelector("#chfRef").value.trim(),
      "Centre No": container.querySelector("#chfCentre").value.trim() || centreCode,
      "Issued Qty": Number(container.querySelector("#chfIssued").value) || 0,
      "Issued Serial Nos": container.querySelector("#chfIssuedSer").value.trim(),
      "Damaged Qty": Number(container.querySelector("#chfDmgQty").value) || 0,
      "Damaged Serials": container.querySelector("#chfDmgSer").value.trim(),
      "Updated At": nowStamp()
    });
    container.querySelector("#chfEditKey").value = "";
    container.querySelector("#chfModeBadge").textContent = "New Entry";
    await loadAll();
    setOk("Chief register saved.");
  });
  container.querySelector("#chfCancelBtn").addEventListener("click", () => {
    container.querySelector("#chfEditKey").value = "";
    container.querySelector("#chfModeBadge").textContent = "New Entry";
  });

  container.querySelector("#ctrSaveBtn").addEventListener("click", async () => {
    const dt = normDateISO(container.querySelector("#ctrDate").value);
    const sh = normShift(container.querySelector("#ctrShift").value);
    if (!dt) return setErr("Date select karein.");
    const openS = Number(container.querySelector("#ctrOpen").value) || 0;
    const recS = Number(container.querySelector("#ctrRec").value) || 0;
    const appS = Number(container.querySelector("#ctrApp").value) || 0;
    const consS = Number(container.querySelector("#ctrCons").value) || 0;
    const dmgQty = Number(container.querySelector("#ctrDmgQty").value) || 0;
    const retQty = Number(container.querySelector("#ctrRetQty").value) || 0;
    const balS = (openS + recS) - consS - dmgQty - retQty;
    const editKey = container.querySelector("#ctrEditKey").value;
    const key = editKey || nextKey(cache.rawCentre, "bookRegister");

    await set(ref(rtdb, `${paths.centre}/${key}`), {
      Username: userRaw,
      Session: container.querySelector("#ctrSession").value.trim(),
      Institution: collegeTitle,
      "Centre No": centreCode,
      "Folio No": container.querySelector("#ctrFolio").value.trim(),
      "Date_Session_Entry": `${dt} / ${sh}`,
      "Opening Stock": openS,
      Received: recS,
      "Chief Folio_Entry": container.querySelector("#ctrChiefRef").value.trim(),
      "Total Stock": openS + recS,
      Appeared: appS,
      Consumed: consS,
      "Sr No Range": container.querySelector("#ctrRange").value.trim(),
      "Damaged Qty & Serials": dmgQty ? `${dmgQty} ${container.querySelector("#ctrDmgSer").value.trim()}`.trim() : 0,
      "Closing Balance": balS,
      "Returned Qty & Serials": retQty ? `${retQty} ${container.querySelector("#ctrRetSer").value.trim()}`.trim() : container.querySelector("#ctrRetSer").value.trim(),
      "Updated At": nowStamp()
    });
    container.querySelector("#ctrEditKey").value = "";
    container.querySelector("#ctrModeBadge").textContent = "New Entry";
    await loadAll();
    setOk("Centre register saved.");
  });
  container.querySelector("#ctrCancelBtn").addEventListener("click", () => {
    container.querySelector("#ctrEditKey").value = "";
    container.querySelector("#ctrModeBadge").textContent = "New Entry";
  });

  container.querySelector("#ecSaveBtn").addEventListener("click", async () => {
    const s36 = Number(container.querySelector("#ecS36").value) || 0;
    const r36 = Number(container.querySelector("#ecR36").value) || 0;
    const c36 = Number(container.querySelector("#ecC36").value) || 0;
    const t36 = Number(container.querySelector("#ecT36").value) || 0;
    const d36 = Number(container.querySelector("#ecD36").value) || 0;
    const b36 = (s36 + r36) - c36 - t36 - d36;
    const s40 = Number(container.querySelector("#ecS40").value) || 0;
    const r40 = Number(container.querySelector("#ecR40").value) || 0;
    const c40 = Number(container.querySelector("#ecC40").value) || 0;
    const sSup = Number(container.querySelector("#ecSSup").value) || 0;
    const rSup = Number(container.querySelector("#ecRSup").value) || 0;
    const cSup = Number(container.querySelector("#ecCSup").value) || 0;
    const editKey = container.querySelector("#ecEditKey").value;
    const key = editKey || nextKey(cache.rawEc2m, "ec2m");

    await set(ref(rtdb, `${paths.ec2m}/${key}`), {
      Username: userRaw,
      "Centre No": centreCode,
      Station: container.querySelector("#ecStation").value.trim(),
      Building: container.querySelector("#ecBuilding").value.trim(),
      Session: container.querySelector("#ecSession").value.trim(),
      Stock_36: s36, Rec_36: r36, Cons_36: c36, Trans_36: t36, Dmg_36: d36, Bal_36: b36,
      Stock_40: s40, Rec_40: r40, Cons_40: c40, Trans_40: 0, Dmg_40: 0, Bal_40: (s40 + r40) - c40,
      Stock_Sup: sSup, Rec_Sup: rSup, Cons_Sup: cSup, Trans_Sup: 0, Dmg_Sup: 0, Bal_Sup: (sSup + rSup) - cSup,
      Remarks: container.querySelector("#ecRemarks").value.trim(),
      "Updated At": nowStamp()
    });
    container.querySelector("#ecEditKey").value = "";
    container.querySelector("#ecModeBadge").textContent = "New Entry";
    await loadAll();
    setOk("Ec-2(m) saved.");
  });
  container.querySelector("#ecCancelBtn").addEventListener("click", () => {
    container.querySelector("#ecEditKey").value = "";
    container.querySelector("#ecModeBadge").textContent = "New Entry";
  });

  container.addEventListener("click", async (e) => {
    const t = e.target;
    if (t.dataset.batchEdit) {
      const r = cache.rawBatches[t.dataset.batchEdit];
      if (!r) return;
      container.querySelector("#batchEditKey").value = t.dataset.batchEdit;
      container.querySelector("#batchDate").value = normDateISO(r.date);
      container.querySelector("#batchShift").value = normShift(r.shift);
      container.querySelector("#batchQty").value = r.qty || 0;
      container.querySelector("#batchRef").value = r.challanRef || "";
      container.querySelector("#batchSerial").value = r.serialRange || "";
      container.querySelector("#batchModeBadge").textContent = `Editing ${t.dataset.batchEdit}`;
    } else if (t.dataset.batchDel) {
      await remove(ref(rtdb, `${paths.batches}/${t.dataset.batchDel}`));
      await loadAll();
    } else if (t.dataset.chfEdit) {
      const r = cache.rawChief[t.dataset.chfEdit];
      if (!r) return;
      setActiveTab("chief");
      container.querySelector("#chfEditKey").value = t.dataset.chfEdit;
      container.querySelector("#chfSession").value = r.Session || "";
      container.querySelector("#chfFolio").value = r["Folio No"] || "";
      container.querySelector("#chfEntry").value = r["Date/Entry No"] || "";
      container.querySelector("#chfOpenA").value = r["Opening (A)"] || 0;
      container.querySelector("#chfRecB").value = r["Received (B)"] || 0;
      container.querySelector("#chfRef").value = r["Challan/Ref"] || "";
      container.querySelector("#chfCentre").value = r["Centre No"] || centreCode;
      container.querySelector("#chfIssued").value = r["Issued Qty"] || 0;
      container.querySelector("#chfIssuedSer").value = r["Issued Serial Nos"] || "";
      container.querySelector("#chfDmgQty").value = r["Damaged Qty"] || 0;
      container.querySelector("#chfDmgSer").value = r["Damaged Serials"] || "";
      container.querySelector("#chfModeBadge").textContent = `Editing ${t.dataset.chfEdit}`;
    } else if (t.dataset.chfDel) {
      await remove(ref(rtdb, `${paths.chief}/${t.dataset.chfDel}`));
      await loadAll();
    } else if (t.dataset.ctrEdit) {
      const r = cache.rawCentre[t.dataset.ctrEdit];
      if (!r) return;
      setActiveTab("centre");
      const parts = String(r.Date_Session_Entry || "").split("/");
      container.querySelector("#ctrEditKey").value = t.dataset.ctrEdit;
      container.querySelector("#ctrDate").value = normDateISO(parts[0] || "");
      container.querySelector("#ctrShift").value = normShift(parts[1] || "Morning");
      container.querySelector("#ctrSession").value = r.Session || "";
      container.querySelector("#ctrFolio").value = r["Folio No"] || "";
      container.querySelector("#ctrOpen").value = r["Opening Stock"] || 0;
      container.querySelector("#ctrRec").value = r.Received || 0;
      container.querySelector("#ctrChiefRef").value = r["Chief Folio_Entry"] || "";
      container.querySelector("#ctrApp").value = r.Appeared || 0;
      container.querySelector("#ctrCons").value = r.Consumed || 0;
      container.querySelector("#ctrRange").value = r["Sr No Range"] || "";
      container.querySelector("#ctrDmgQty").value = parseNumericFromText(r["Damaged Qty & Serials"] || 0);
      container.querySelector("#ctrRetSer").value = r["Returned Qty & Serials"] || "";
      container.querySelector("#ctrModeBadge").textContent = `Editing ${t.dataset.ctrEdit}`;
    } else if (t.dataset.ctrDel) {
      await remove(ref(rtdb, `${paths.centre}/${t.dataset.ctrDel}`));
      await loadAll();
    } else if (t.dataset.ecEdit) {
      const r = cache.rawEc2m[t.dataset.ecEdit];
      if (!r) return;
      setActiveTab("ec2m");
      container.querySelector("#ecEditKey").value = t.dataset.ecEdit;
      container.querySelector("#ecStation").value = r.Station || "";
      container.querySelector("#ecBuilding").value = r.Building || "";
      container.querySelector("#ecSession").value = r.Session || "";
      container.querySelector("#ecS36").value = r.Stock_36 || 0;
      container.querySelector("#ecR36").value = r.Rec_36 || 0;
      container.querySelector("#ecC36").value = r.Cons_36 || 0;
      container.querySelector("#ecT36").value = r.Trans_36 || 0;
      container.querySelector("#ecD36").value = r.Dmg_36 || 0;
      container.querySelector("#ecS40").value = r.Stock_40 || 0;
      container.querySelector("#ecR40").value = r.Rec_40 || 0;
      container.querySelector("#ecC40").value = r.Cons_40 || 0;
      container.querySelector("#ecSSup").value = r.Stock_Sup || 0;
      container.querySelector("#ecRSup").value = r.Rec_Sup || 0;
      container.querySelector("#ecCSup").value = r.Cons_Sup || 0;
      container.querySelector("#ecRemarks").value = r.Remarks || "";
      container.querySelector("#ecModeBadge").textContent = `Editing ${t.dataset.ecEdit}`;
    } else if (t.dataset.ecDel) {
      await remove(ref(rtdb, `${paths.ec2m}/${t.dataset.ecDel}`));
      await loadAll();
    }
  });

  setActiveTab("centre");
  loadAll().catch((e) => setErr(e.message));
  return () => {};
}

export const mountBookRegister = mountBookRegisterModule;
export const mountBookRegModule = mountBookRegisterModule;
export const mountBookRegisterUI = mountBookRegisterModule;
export default mountBookRegisterModule;
