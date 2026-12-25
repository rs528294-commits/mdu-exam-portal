import {
  normRoomKey,
  subscribeSeatingSummaryForFrame,
  subscribeDutyShift,
  subscribeDutyLockState,
  saveDutyAssignment,
  deleteDutyAssignment,
  clearDutyShift,
  listStaffMasterRecords,
  importLegacyDutyAndLocksFromWorkbook
} from "../services/duty.service.js";
import { loadEffectiveRoomsForFrame, normalizeDateISO } from "../services/seating.service.js";
import { subscribeCenterSection } from "../services/center-db.service.js";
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

function normNameKey(n) {
  return String(n ?? "")
    .toLowerCase()
    .replace(/\b(dr\.?|sh\.?|shri|smt\.?|ms\.?|mr\.?|mrs\.?)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function normalizeEc23Designation(role = "") {
  const raw = String(role || "").trim();
  const low = raw.toLowerCase();
  if (!raw) return "Assistant";
  if (low === "clerk" || low === "centre clerk" || low === "center clerk") return "Centre Clerk";
  return raw;
}

function isAssistantRole(role = "") {
  const r = String(role || "").trim().toLowerCase();
  return r === "assistant" || r === "asstt." || r === "asstt" || r === "invigilator";
}

function isExcludedFromEc23(role = "") {
  const r = String(role || "").trim().toLowerCase();
  return (
    r.includes("chief superintendent") ||
    r.includes("centre superintendent") ||
    r.includes("center superintendent") ||
    r.includes("chief clerk")
  );
}

const EFFECTIVE_ROLES = [
  "Assistant",
  "Deputy Superintendent",
  "Centre Clerk",
  "Daftari",
  "Waterman",
  "Sweeper",
  "Chowkidar",
  "Centre Superintendent",
  "Chief Superintendent",
  "Chief Clerk"
];

export function mountDutyBoard(container, { username, frame, onCounts }) {
  let activeDate = normalizeDateISO(frame?.date) || new Date().toISOString().slice(0, 10);
  let activeShift = frame?.shift || "Morning";
  let isLocked = false;

  let staffMaster = [];
  let effectiveRooms = [];
  let seatingSummaryByRoom = {};
  let totalFrameCandidates = 0;
  let dutyRecords = [];

  let chiefSupdt = "";
  let centreSupdt = "";
  let deputySupdt = "";
  let rowDrafts = {};
  let pendingDutyWb = null;

  let unsubStaff = null;
  let unsubSeating = null;
  let unsubDuty = null;
  let unsubLock = null;
  let unsubFrame = null;
  let destroyed = false;

  const placeKey = () => `mdu_duty_place_${String(username || "default").toLowerCase()}`;

  container.innerHTML = `
    <style>
      .duty-top-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(250px, 1fr)); gap: 10px; margin-bottom: 10px; }
      .duty-role-card { background: #fff; border: 1px solid #cbd5e1; border-radius: 8px; padding: 10px; }
      .duty-role-card select { width: 100%; margin-top: 6px; }
      .duty-note { font-size: 11px; color: #64748b; margin-top: 5px; line-height: 1.35; }
      .duty-toolbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; margin-bottom: 10px; }
      .duty-table-wrap { max-height: 460px; overflow: auto; border: 1px solid #cbd5e1; border-radius: 8px; background: #fff; }
      .duty-table th, .duty-table td { vertical-align: middle; }
      .duty-table tr.off-row { opacity: 0.65; background: #f8fafc; }
      .duty-table select { min-width: 155px; }
      .duty-preview-box { margin-top: 12px; border: 1.5px solid #0f172a; border-radius: 8px; padding: 24px 36px; background: #fff; color: #000; font-family: "Times New Roman", Times, serif; }
      .duty-preview-box .ec23-press-row { display: flex; justify-content: space-between; font-size: 11px; margin-bottom: 4px; color: #000; }
      .duty-preview-box .ec23-univ { text-align: center; font-weight: 700; font-size: 17px; letter-spacing: 0.4px; color: #000; }
      .duty-preview-box .ec23-sub { text-align: center; font-size: 13px; margin: 4px 0 10px; color: #000; }
      .duty-preview-box .ec23-note { text-align: center; font-size: 11px; margin: 6px 0 10px; color: #000; }
      .duty-preview-box table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 12.5px; margin-top: 0; }
      .duty-preview-box th, .duty-preview-box td { border: 1.2px solid #000; padding: 6px 8px; color: #000; background: #fff; vertical-align: middle; }
      .duty-preview-box .ec23-meta-table td.lbl { font-weight: 700; background: #fafafa; }
      .duty-preview-box .ec23-grid-table th { background: #f3f4f6; font-weight: 700; }
      .duty-preview-box .ec23-footer { display: flex; justify-content: space-between; margin-top: 40px; font-size: 13px; font-weight: 700; color: #000; }
    </style>

    <div class="subbox">
      <div class="duty-toolbar">
        <div class="row">
          <h3 style="margin:0;">Live Center Staff Assignment Chart (Form No. Ec-2(3))</h3>
          <span id="dutyBadge" class="badge badge-base">Loading...</span>
          <span id="dutyLockBadge" class="badge badge-base">Unlocked</span>
          <span id="dutyTotalCandBadge" class="badge badge-base">Date/Shift Candidates: 0</span>
          <span id="dutyFrameChip" class="badge badge-base">${esc(fmtDate(activeDate))} (${esc(activeShift)})</span>
        </div>
        <div class="row">
          <span id="dutyShiftCandBadge" class="badge badge-base">Shift Candidates: 0</span>
          <button type="button" id="dutySyncBtn" class="ghost">Sync Room Strength</button>
          <button type="button" id="dutySaveRosterBtn">Save Duty Roster</button>
          <label class="small fw-bold">Place:
            <input id="dutyPlace" value="Sampla" style="width:110px;" />
          </label>
          <button type="button" id="dutyLockBtn" class="warn">Lock Module</button>
        </div>
      </div>

      <div class="duty-top-grid">
        <div class="duty-role-card">
          <strong class="small">1. Chief Supdt. / Supdt.-in-Chief (Principal / Acting):</strong>
          <select id="dutyChiefSelect"></select>
          <div class="duty-note">Category 1 Bill (₹250) — Ec-2(3) print se exclude rahega.</div>
        </div>
        <div class="duty-role-card">
          <strong class="small">2. Centre Superintendent (Regular / Acting):</strong>
          <select id="dutyCentreSelect"></select>
          <div class="duty-note">Category 2 Bill (₹250) — Ec-2(3) print se exclude rahega.</div>
        </div>
        <div class="duty-role-card">
          <strong class="small">3. Deputy Superintendent (Regular / Acting):</strong>
          <select id="dutyDeputySelect"></select>
          <div id="dutyStrengthRuleNote" class="duty-note">Strength &lt; 30 par Deputy Supdt. Assistant ke roop mein kaam karega.</div>
        </div>
      </div>
    </div>

    <div class="subbox row" style="justify-content:space-between;">
      <div class="row">
        <label class="small fw-bold">Legacy Excel Duty Backfill (.xlsx):
          <input type="file" id="dutyLegacyFile" accept=".xlsx,.xls" />
        </label>
        <button type="button" id="dutyPreviewLegacyBtn" class="ghost">Preview Import</button>
        <button type="button" id="dutyApplyLegacyBtn" class="secondary" disabled>Import Duty &amp; Locks</button>
      </div>
      <span id="dutyLegacySummary" class="small"></span>
    </div>

    <div id="dutyErr" class="err"></div>
    <div id="dutyOk" class="ok"></div>

    <div class="duty-table-wrap">
      <table class="duty-table" style="margin:0;">
        <thead>
          <tr>
            <th style="width:72px;text-align:center;">On Shift?</th>
            <th>Staff Name</th>
            <th>Master Designation</th>
            <th>Effective Duty Role</th>
            <th>Assign Exam Room / Duty Area</th>
            <th style="width:125px;text-align:center;">No. of Candidates</th>
          </tr>
        </thead>
        <tbody id="dutyTableBody"></tbody>
      </table>
    </div>

    <div class="subbox row" style="justify-content:center;margin-top:12px;">
      <button type="button" id="dutyPrintChartBtn">Official Duty Print (Ec-2(3))</button>
      <button type="button" id="dutyPrintSlipsBtn" class="secondary">Print Duty Slips</button>
      <button type="button" id="dutyExcelBtn" class="ghost">Download Excel (.xlsx)</button>
      <button type="button" id="dutyClearBtn" class="ghost">Clear Frame Duties</button>
    </div>

    <div class="subbox" style="margin-top:12px;">
      <div class="row" style="justify-content:space-between;margin-bottom:6px;">
        <strong>Official Duty Print Preview (Ec-2(3))</strong>
        <span class="small" style="color:#64748b;">Deputy Supdt. #1 • Same-room Assistants merged • Chief Supdt. &amp; Chief Clerk excluded</span>
      </div>
      <div id="dutyPreviewArea" class="duty-preview-box"></div>
    </div>
  `;

  const setErr = (m) => { container.querySelector("#dutyErr").textContent = m || ""; if (m) container.querySelector("#dutyOk").textContent = ""; };
  const setOk = (m) => { container.querySelector("#dutyOk").textContent = m || ""; if (m) container.querySelector("#dutyErr").textContent = ""; };

  const placeEl = container.querySelector("#dutyPlace");
  const chiefSel = container.querySelector("#dutyChiefSelect");
  const centreSel = container.querySelector("#dutyCentreSelect");
  const deputySel = container.querySelector("#dutyDeputySelect");
  const dutyLegacyFileEl = container.querySelector("#dutyLegacyFile");
  const dutyLegacySumEl = container.querySelector("#dutyLegacySummary");
  const dutyApplyLegacyBtn = container.querySelector("#dutyApplyLegacyBtn");

  try { placeEl.value = localStorage.getItem(placeKey()) || "Sampla"; } catch (_) {}
  placeEl.addEventListener("input", () => {
    try { localStorage.setItem(placeKey(), placeEl.value.trim() || "Sampla"); } catch (_) {}
    renderOfficialPreview();
  });

  container.querySelector("#dutyPreviewLegacyBtn").addEventListener("click", () => {
    const file = dutyLegacyFileEl.files?.[0];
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
        const dRows = wb.Sheets.Duty_State_Store ? window.XLSX.utils.sheet_to_json(wb.Sheets.Duty_State_Store).filter(matchUser) : [];
        const lRows = wb.Sheets.Locks_Master
          ? window.XLSX.utils.sheet_to_json(wb.Sheets.Locks_Master).filter((r) => matchUser(r) && String(r.ModuleKey ?? "").toLowerCase() === "duty")
          : [];
        pendingDutyWb = wb;
        dutyApplyLegacyBtn.disabled = false;
        dutyLegacySumEl.textContent = `Preview (${username || "all"}): Duty rows ${dRows.length}, Duty locks ${lRows.length}`;
        setOk("Dry-run ready. 'Import Duty & Locks' dabayein.");
      } catch (e) {
        pendingDutyWb = null;
        dutyApplyLegacyBtn.disabled = true;
        setErr(e.message || "Excel read failed.");
      }
    };
    reader.readAsArrayBuffer(file);
  });

  dutyApplyLegacyBtn.addEventListener("click", async () => {
    if (!pendingDutyWb) return setErr("Pehle Preview Import karein.");
    try {
      const res = await importLegacyDutyAndLocksFromWorkbook(pendingDutyWb, username);
      dutyApplyLegacyBtn.disabled = true;
      pendingDutyWb = null;
      dutyLegacyFileEl.value = "";
      setOk(`Imported: ${res.dutyImported} duties, ${res.locksImported} duty locks (${res.framesWithSeating} seating frames synced).`);
    } catch (e) {
      setErr(e.message || "Import failed.");
    }
  });

  function mergeDisplayStaffList() {
    const map = new Map();
    staffMaster.forEach((s) => {
      if (!s?.name) return;
      map.set(normNameKey(s.name) || s.name.toLowerCase(), { ...s, isMaster: true });
    });
    dutyRecords.forEach((r) => {
      const name = String(r?.staffName || "").trim();
      if (!name) return;
      const key = normNameKey(name) || name.toLowerCase();
      if (!map.has(key)) {
        map.set(key, {
          id: r.id,
          name,
          designation: normalizeEc23Designation(r.role || "Assistant"),
          beneficiaryId: r.beneficiaryId || "",
          isMaster: false
        });
      }
    });
    return [...map.values()];
  }

  function findSeatingRoomMeta(roomName) {
    if (!roomName) return null;
    const key = normRoomKey(roomName);
    if (seatingSummaryByRoom[key]) return seatingSummaryByRoom[key];
    return Object.values(seatingSummaryByRoom).find((s) => normRoomKey(s.room) === key) || null;
  }

  function isDeputyAssistantMode() {
    return totalFrameCandidates > 0 && totalFrameCandidates < 30;
  }

  function updateStrengthNote() {
    container.querySelector("#dutyTotalCandBadge").textContent = `Date/Shift Candidates: ${totalFrameCandidates}`;
    const noteEl = container.querySelector("#dutyStrengthRuleNote");
    if (isDeputyAssistantMode()) {
      noteEl.innerHTML = `<span style="color:#b45309;font-weight:700;">Strength ${totalFrameCandidates} &lt; 30: Deputy Supdt. works as Assistant.</span>`;
    } else {
      noteEl.textContent = `Current Frame Strength: ${totalFrameCandidates}. Strength < 30 par Deputy Supdt. Assistant ke roop mein kaam karega.`;
    }
  }

  function getRoomOptionsHtml(selectedRoom = "") {
    const names = [...new Set([
      ...effectiveRooms.map((r) => r.name),
      ...Object.values(seatingSummaryByRoom).map((s) => s.room),
      ...(selectedRoom ? [selectedRoom] : [])
    ])].filter(Boolean);

    return (
      `<option value="">On Duty / Select Room</option>` +
      names.map((n) => {
        const meta = findSeatingRoomMeta(n);
        const tag = meta ? ` (${meta.seats})` : "";
        const sel = normRoomKey(n) === normRoomKey(selectedRoom) ? "selected" : "";
        return `<option value="${esc(n)}" ${sel}>${esc(n)}${esc(tag)}</option>`;
      }).join("")
    );
  }

  function renderTopRoleDropdowns() {
    const list = mergeDisplayStaffList();
    const opts = (picked) =>
      `<option value="">-- Select --</option>` +
      list.map((s) => {
        const lbl = s.designation ? `${s.name} (${normalizeEc23Designation(s.designation)})` : s.name;
        const sel = normNameKey(s.name) === normNameKey(picked) ? "selected" : "";
        return `<option value="${esc(s.name)}" ${sel}>${esc(lbl)}</option>`;
      }).join("");

    chiefSel.innerHTML = opts(chiefSupdt);
    centreSel.innerHTML = opts(centreSupdt);
    deputySel.innerHTML = opts(deputySupdt);
  }

  function hydrateDraftsFromSavedDuties() {
    const nextDrafts = {};
    chiefSupdt = "";
    centreSupdt = "";
    deputySupdt = "";

    dutyRecords.forEach((r) => {
      const roleLow = String(r.role || "").toLowerCase();
      const masterMatch = staffMaster.find((m) => normNameKey(m.name) === normNameKey(r.staffName));
      const masterDesig = String(masterMatch?.designation || "").toLowerCase();

      if (roleLow.includes("chief superintendent")) chiefSupdt = r.staffName;
      else if (roleLow.includes("centre superintendent") || roleLow.includes("center superintendent")) centreSupdt = r.staffName;
      else if (roleLow.includes("deputy superintendent") || masterDesig.includes("deputy superintendent")) {
        deputySupdt = r.staffName;
      }

      const key = normNameKey(r.staffName) || String(r.staffName || "").toLowerCase();
      if (key) {
        const meta = findSeatingRoomMeta(r.room);
        nextDrafts[key] = {
          id: r.id,
          onShift: true,
          role: normalizeEc23Designation(r.role || "Assistant"),
          room: meta?.room || r.room || "",
          beneficiaryId: r.beneficiaryId || masterMatch?.beneficiaryId || "",
          rollRange: meta?.rollRange || r.rollRange || "",
          seats: meta?.seats ?? r.seats ?? 0,
          codes: meta?.codes || r.codes || []
        };
      }
    });

    rowDrafts = nextDrafts;
    renderTopRoleDropdowns();
  }

  function getEffectiveRoleForDraft(staffName, draft) {
    const isDeputyPicked = deputySupdt && normNameKey(deputySupdt) === normNameKey(staffName);
    if (isDeputyPicked) return isDeputyAssistantMode() ? "Assistant" : "Deputy Superintendent";
    return normalizeEc23Designation(draft?.role || "Assistant");
  }

  function buildOfficialChartRows() {
    const deputyAsAssistant = isDeputyAssistantMode();
    const displayStaff = mergeDisplayStaffList();
    const rows = [];

    // 1. Deputy Superintendent always first
    if (deputySupdt) {
      const dKey = normNameKey(deputySupdt) || deputySupdt.toLowerCase();
      const dDraft = rowDrafts[dKey] || {};
      const meta = findSeatingRoomMeta(dDraft.room);
      const desig = deputyAsAssistant ? "Assistant" : "Deputy Superintendent";
      rows.push({
        name: deputySupdt,
        designation: desig,
        room: dDraft.room || "On Duty",
        isAssistant: deputyAsAssistant,
        seats: deputyAsAssistant ? (meta?.seats ?? (dDraft.seats || "")) : ""
      });
    }

    // 2. Remaining on-shift staff (teaching assistants grouped together by room so rowspan merges cleanly)
    const assistantRows = [];
    const otherRows = [];

    displayStaff.forEach((s) => {
      const key = normNameKey(s.name) || s.name.toLowerCase();
      if (deputySupdt && key === (normNameKey(deputySupdt) || deputySupdt.toLowerCase())) return;
      const d = rowDrafts[key];
      if (!d?.onShift) return;
      const effRole = getEffectiveRoleForDraft(s.name, d);
      if (isExcludedFromEc23(effRole) || isExcludedFromEc23(s.designation)) return;

      const meta = findSeatingRoomMeta(d.room);
      const asst = isAssistantRole(effRole);
      const item = {
        name: s.name,
        designation: normalizeEc23Designation(effRole),
        room: d.room || "On Duty",
        isAssistant: asst,
        seats: asst ? (meta?.seats ?? (d.seats || "")) : ""
      };

      if (asst) assistantRows.push(item);
      else otherRows.push(item);
    });

    assistantRows.sort((a, b) =>
      String(a.room || "").localeCompare(String(b.room || ""), undefined, { numeric: true }) ||
      String(a.name || "").localeCompare(String(b.name || ""))
    );

    return [...rows, ...assistantRows, ...otherRows];
  }

  function buildOfficialChartHtml() {
    const prof = window.mduPortal?.getProfile() || {};
    const college = prof.collegeName || "GOVT. COLLEGE SAMPLA";
    const centre = prof.centreCode || "819";
    const place = placeEl.value.trim() || "Sampla";
    const dispDateShift = `${fmtDate(activeDate)} (${activeShift})`;
    const rows = buildOfficialChartRows();

    // Compute rowspan for consecutive Assistant rows sharing the same assigned room (excluding generic "On Duty")
    const roomSpan = rows.map(() => 1);
    const roomSkip = rows.map(() => false);
    for (let i = 0; i < rows.length; i++) {
      if (roomSkip[i]) continue;
      const r = rows[i];
      const rKey = normRoomKey(r.room);
      if (!r.isAssistant || !rKey || rKey === "on duty") continue;
      let span = 1;
      for (let j = i + 1; j < rows.length; j++) {
        const next = rows[j];
        if (next.isAssistant && normRoomKey(next.room) === rKey) {
          span++;
          roomSkip[j] = true;
        } else {
          break;
        }
      }
      roomSpan[i] = span;
    }

    const minRows = Math.max(rows.length, 8);
    const bodyHtml = Array.from({ length: minRows }, (_, i) => {
      const r = rows[i];
      if (!r) {
        return `
          <tr style="height:28px;">
            <td style="text-align:center;">${i + 1}</td>
            <td></td>
            <td></td>
            <td style="text-align:center;"></td>
            <td style="text-align:center;"></td>
            <td></td>
          </tr>
        `;
      }
      const roomAndCandCells = roomSkip[i]
        ? ""
        : `<td style="text-align:center;" ${roomSpan[i] > 1 ? `rowspan="${roomSpan[i]}"` : ""}>${esc(r.room || "On Duty")}</td>
           <td style="text-align:center;" ${roomSpan[i] > 1 ? `rowspan="${roomSpan[i]}"` : ""}>${r.isAssistant && r.seats !== "" ? esc(r.seats) : ""}</td>`;

      return `
        <tr style="height:28px;">
          <td style="text-align:center;">${i + 1}</td>
          <td>${esc(r.name)}</td>
          <td>${esc(normalizeEc23Designation(r.designation))}</td>
          ${roomAndCandCells}
          <td></td>
        </tr>
      `;
    }).join("");

    return `
      <div class="ec23-sheet">
        <div class="ec23-press-row">
          <span><b>Form No. Ec-2(3)</b></span>
          <span>L-916-80,000-M.D.U. Press_CTF</span>
        </div>

        <div class="ec23-univ">MAHARSHI DAYANAND UNIVERSITY, ROHTAK</div>
        <div class="ec23-sub">Daily Attendance Chart for the Supervisory Staff and Service Staff at</div>

        <table class="ec23-meta-table">
          <tr>
            <td class="lbl">Examination Centre No.</td>
            <td class="val">${esc(centre)}</td>
            <td class="lbl">College</td>
            <td class="val">${esc(college)}</td>
          </tr>
          <tr>
            <td class="lbl">Place</td>
            <td class="val">${esc(place)}</td>
            <td class="lbl">Date</td>
            <td class="val">${esc(dispDateShift)}</td>
          </tr>
        </table>

        <div class="ec23-note">
          Please prepare three copies (one for AR/DR Conduct, one for Bill, one for Supdt record).
        </div>

        <table class="ec23-grid-table">
          <thead>
            <tr>
              <th style="width:76px;text-align:center;">Serial No.</th>
              <th style="width:24%;">Name</th>
              <th style="width:18%;">Designation</th>
              <th style="width:14%;text-align:center;">Room</th>
              <th style="width:16%;text-align:center;">No. of Candidates</th>
              <th style="width:16%;text-align:center;">Signature</th>
            </tr>
          </thead>
          <tbody>${bodyHtml}</tbody>
        </table>

        <div class="ec23-footer">
          <span>Date:</span>
          <span>Signature of the Center Supdt.</span>
        </div>
      </div>
    `;
  }

  function renderOfficialPreview() {
    container.querySelector("#dutyPreviewArea").innerHTML = buildOfficialChartHtml();
  }

  function renderTable() {
    const tbody = container.querySelector("#dutyTableBody");
    updateStrengthNote();

    const displayStaff = mergeDisplayStaffList();
    if (!displayStaff.length) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;color:#64748b;">Staff Master mein koi record nahi hai.</td></tr>`;
      renderOfficialPreview();
      return;
    }

    let onShiftCount = 0;
    tbody.innerHTML = displayStaff.map((s) => {
      const key = normNameKey(s.name) || s.name.toLowerCase();
      const draft = rowDrafts[key] || {
        onShift: false,
        role: normalizeEc23Designation(s.designation || "Assistant"),
        room: "",
        beneficiaryId: s.beneficiaryId || "",
        rollRange: "",
        seats: 0,
        codes: []
      };
      if (draft.onShift) onShiftCount++;

      const effRole = getEffectiveRoleForDraft(s.name, draft);
      const roomMeta = findSeatingRoomMeta(draft.room);
      const allotted = draft.onShift && isAssistantRole(effRole) ? (roomMeta?.seats ?? draft.seats ?? 0) : "";

      return `
        <tr class="${draft.onShift ? "" : "off-row"}">
          <td style="text-align:center;">
            <input type="checkbox" class="duty-onshift" data-staff="${esc(s.name)}" ${draft.onShift ? "checked" : ""} ${isLocked ? "disabled" : ""} />
          </td>
          <td><b>${esc(s.name)}</b></td>
          <td>${esc(normalizeEc23Designation(s.designation || "-"))}</td>
          <td>
            <select class="duty-role-sel" data-staff="${esc(s.name)}" ${isLocked ? "disabled" : ""}>
              ${EFFECTIVE_ROLES.map((r) => `<option value="${esc(r)}" ${r === effRole ? "selected" : ""}>${esc(r)}</option>`).join("")}
            </select>
          </td>
          <td>
            <select class="duty-room-sel" data-staff="${esc(s.name)}" ${isLocked ? "disabled" : ""}>
              ${getRoomOptionsHtml(draft.room)}
            </select>
          </td>
          <td style="text-align:center;"><b>${esc(allotted)}</b></td>
        </tr>
      `;
    }).join("");

    container.querySelector("#dutyShiftCandBadge").textContent = `Shift Candidates: ${onShiftCount}`;

    tbody.querySelectorAll(".duty-onshift").forEach((chk) =>
      chk.addEventListener("change", () => {
        const key = normNameKey(chk.dataset.staff) || chk.dataset.staff.toLowerCase();
        const master = staffMaster.find((x) => (normNameKey(x.name) || x.name.toLowerCase()) === key);
        const cur = rowDrafts[key] || { role: normalizeEc23Designation(master?.designation || "Assistant"), room: "", beneficiaryId: master?.beneficiaryId || "" };
        rowDrafts[key] = { ...cur, onShift: chk.checked };
        renderTable();
      })
    );

    tbody.querySelectorAll(".duty-role-sel").forEach((sel) =>
      sel.addEventListener("change", () => {
        const key = normNameKey(sel.dataset.staff) || sel.dataset.staff.toLowerCase();
        rowDrafts[key] = { ...(rowDrafts[key] || { onShift: true }), role: normalizeEc23Designation(sel.value) };
        renderTable();
      })
    );

    tbody.querySelectorAll(".duty-room-sel").forEach((sel) =>
      sel.addEventListener("change", () => {
        const key = normNameKey(sel.dataset.staff) || sel.dataset.staff.toLowerCase();
        const room = sel.value;
        const meta = findSeatingRoomMeta(room);
        rowDrafts[key] = {
          ...(rowDrafts[key] || { onShift: true, role: "Assistant" }),
          room,
          rollRange: meta?.rollRange || "",
          seats: meta?.seats || 0,
          codes: meta?.codes || []
        };
        renderTable();
      })
    );

    renderOfficialPreview();
  }

  function applyLockState() {
    const lockBtn = container.querySelector("#dutyLockBtn");
    const lockBadge = container.querySelector("#dutyLockBadge");
    lockBtn.className = isLocked ? "secondary" : "warn";
    lockBtn.textContent = isLocked ? "Unlock Module" : "Lock Module";
    lockBadge.className = isLocked ? "badge badge-ov" : "badge badge-base";
    lockBadge.textContent = isLocked ? "Locked" : "Unlocked";
    chiefSel.disabled = isLocked;
    centreSel.disabled = isLocked;
    deputySel.disabled = isLocked;
    container.querySelector("#dutySaveRosterBtn").disabled = isLocked;
    container.querySelector("#dutyClearBtn").disabled = isLocked;
    renderTable();
  }

  container.querySelector("#dutySyncBtn").addEventListener("click", () => {
    let updated = 0;
    Object.values(rowDrafts).forEach((d) => {
      if (!d?.room) return;
      const meta = findSeatingRoomMeta(d.room);
      if (meta) {
        d.room = meta.room;
        d.rollRange = meta.rollRange || "";
        d.seats = meta.seats || 0;
        d.codes = meta.codes || [];
        updated++;
      }
    });
    renderTable();
    setOk(`Room strength synced (${updated} assigned rooms).`);
  });

  chiefSel.addEventListener("change", () => { chiefSupdt = chiefSel.value; renderOfficialPreview(); });
  centreSel.addEventListener("change", () => { centreSupdt = centreSel.value; renderOfficialPreview(); });
  deputySel.addEventListener("change", () => {
    deputySupdt = deputySel.value;
    if (deputySupdt) {
      const k = normNameKey(deputySupdt) || deputySupdt.toLowerCase();
      rowDrafts[k] = {
        ...(rowDrafts[k] || {}),
        onShift: true,
        role: isDeputyAssistantMode() ? "Assistant" : "Deputy Superintendent"
      };
    }
    renderTable();
  });

  container.querySelector("#dutySaveRosterBtn").addEventListener("click", async () => {
    if (isLocked) return setErr("Duty Board locked hai.");
    try {
      const savedNames = new Set();
      const deputyRole = isDeputyAssistantMode() ? "Assistant" : "Deputy Superintendent";
      const topRoles = [
        [chiefSupdt, "Chief Superintendent"],
        [centreSupdt, "Centre Superintendent"],
        [deputySupdt, deputyRole]
      ];

      for (const [name, role] of topRoles) {
        if (!name) continue;
        const key = normNameKey(name) || name.toLowerCase();
        const m = staffMaster.find((x) => (normNameKey(x.name) || x.name.toLowerCase()) === key);
        const d = rowDrafts[key] || {};
        const meta = findSeatingRoomMeta(d.room);
        await saveDutyAssignment(
          activeDate,
          activeShift,
          {
            id: `top_${role}_${name}`,
            role,
            room: meta?.room || d.room || "",
            staffName: name,
            beneficiaryId: m?.beneficiaryId || "",
            rollRange: meta?.rollRange || d.rollRange || "",
            seats: meta?.seats ?? d.seats ?? 0,
            codes: meta?.codes || d.codes || []
          },
          username
        );
        savedNames.add(key);
      }

      const displayStaff = mergeDisplayStaffList();
      for (const s of displayStaff) {
        const key = normNameKey(s.name) || s.name.toLowerCase();
        const d = rowDrafts[key];
        if (!d?.onShift) {
          if (d?.id) await deleteDutyAssignment(activeDate, activeShift, d.id);
          continue;
        }
        if (savedNames.has(key)) continue;
        const meta = findSeatingRoomMeta(d.room);
        await saveDutyAssignment(
          activeDate,
          activeShift,
          {
            id: d.id || `duty_${s.name}`,
            role: getEffectiveRoleForDraft(s.name, d),
            room: meta?.room || d.room || "",
            staffName: s.name,
            beneficiaryId: s.beneficiaryId || "",
            rollRange: meta?.rollRange || d.rollRange || "",
            seats: meta?.seats ?? d.seats ?? 0,
            codes: meta?.codes || d.codes || []
          },
          username
        );
      }

      setOk("Duty Roster saved to Firebase RTDB.");
    } catch (err) { setErr(err.message); }
  });

  container.querySelector("#dutyLockBtn").addEventListener("click", async () => {
    try {
      await saveFrameModuleLock(activeDate, activeShift, "duty", !isLocked, username);
      setOk(`Duty Board ${!isLocked ? "locked" : "unlocked"}.`);
    } catch (e) { setErr(e.message); }
  });

  container.querySelector("#dutyClearBtn").addEventListener("click", async () => {
    if (isLocked) return setErr("Duty Board locked hai.");
    if (!confirm(`Clear all duties for ${fmtDate(activeDate)} (${activeShift})?`)) return;
    await clearDutyShift(activeDate, activeShift);
    rowDrafts = {};
    chiefSupdt = ""; centreSupdt = ""; deputySupdt = "";
    renderTopRoleDropdowns();
    renderTable();
    setOk("Frame duties cleared.");
  });

  function openPrint(title, bodyHtml) {
    const w = window.open("", "_blank");
    w.document.write(`<!DOCTYPE html><html><head><title>${esc(title)}</title><style>
      @page { size: A4 portrait; margin: 14mm 16mm; }
      body { font-family: "Times New Roman", Times, serif; color: #000; margin: 0; background: #fff; }
      .ec23-sheet { width: 100%; }
      .ec23-press-row { display: flex; justify-content: space-between; font-size: 11px; margin-bottom: 4px; }
      .ec23-univ { text-align: center; font-weight: 700; font-size: 17px; letter-spacing: 0.4px; }
      .ec23-sub { text-align: center; font-size: 13px; margin: 4px 0 10px; }
      .ec23-note { text-align: center; font-size: 11px; margin: 6px 0 10px; }
      .ec23-meta-table, .ec23-grid-table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 12.5px; }
      .ec23-meta-table td, .ec23-grid-table th, .ec23-grid-table td { border: 1.2px solid #000; padding: 6px 8px; word-wrap: break-word; vertical-align: middle; }
      .ec23-meta-table .lbl { font-weight: 700; width: 22%; background: #fafafa; }
      .ec23-meta-table .val { width: 28%; }
      .ec23-grid-table th { background: #f3f4f6; font-weight: 700; }
      .ec23-footer { display: flex; justify-content: space-between; margin-top: 44px; font-size: 13px; font-weight: 700; }
      .slip { border: 1.5px solid #000; padding: 12px; margin-bottom: 12px; page-break-inside: avoid; }
    </style></head><body>${bodyHtml}<script>setTimeout(()=>window.print(),250)<\/script></body></html>`);
    w.document.close();
  }

  container.querySelector("#dutyPrintChartBtn").addEventListener("click", () => {
    openPrint("Form No. Ec-2(3) Duty Chart", buildOfficialChartHtml());
  });

  container.querySelector("#dutyPrintSlipsBtn").addEventListener("click", () => {
    const prof = window.mduPortal?.getProfile() || {};
    const slips = dutyRecords
      .filter((r) => !isExcludedFromEc23(r.role))
      .map((r) => {
        const meta = findSeatingRoomMeta(r.room);
        const seats = isAssistantRole(r.role) ? (meta?.seats ?? r.seats ?? 0) : "-";
        return `
          <div class="slip">
            <div><b>${esc(prof.collegeName || "GOVT. COLLEGE SAMPLA")} (${esc(prof.centreCode || "819")})</b> — Duty Slip</div>
            <div style="margin-top:6px;"><b>Date / Shift:</b> ${esc(fmtDate(activeDate))} (${esc(activeShift)}) | <b>Room:</b> ${esc(r.room || "On Duty")}</div>
            <div><b>Role:</b> ${esc(normalizeEc23Designation(r.role))} | <b>Staff:</b> ${esc(r.staffName)} | <b>Ben ID:</b> ${esc(r.beneficiaryId || "-")}</div>
            <div><b>Seats:</b> ${esc(seats)} | <b>Roll Range:</b> ${esc(meta?.rollRange || r.rollRange || "-")} | <b>QPIDs:</b> ${esc((meta?.codes || r.codes || []).join(", ") || "-")}</div>
          </div>
        `;
      }).join("");
    openPrint("Staff Duty Slips", slips);
  });

  container.querySelector("#dutyExcelBtn").addEventListener("click", () => {
    if (typeof window.XLSX === "undefined") return setErr("SheetJS (XLSX) load nahi hui.");
    const aoa = [
      ["Date", "Shift", "Place", "Chief Supdt", "Centre Supdt", "Deputy Supdt", "Staff Name", "Role", "Room", "Beneficiary ID", "Seats", "Roll Range", "QPIDs"],
      ...dutyRecords.map((r) => {
        const meta = findSeatingRoomMeta(r.room);
        return [
          fmtDate(activeDate),
          activeShift,
          placeEl.value || "Sampla",
          chiefSupdt,
          centreSupdt,
          deputySupdt,
          r.staffName,
          normalizeEc23Designation(r.role),
          r.room || "On Duty",
          r.beneficiaryId || "",
          isAssistantRole(r.role) ? (meta?.seats ?? r.seats ?? 0) : "",
          meta?.rollRange || r.rollRange || "",
          (meta?.codes || r.codes || []).join(", ")
        ];
      })
    ];
    const wb = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(aoa), "Ec2_3_Duty");
    window.XLSX.writeFile(wb, `Duty_Ec2_3_${activeDate}_${activeShift}.xlsx`);
  });

  async function bindFrame() {
    container.querySelector("#dutyFrameChip").textContent = `${fmtDate(activeDate)} (${activeShift})`;
    rowDrafts = {};
    chiefSupdt = "";
    centreSupdt = "";
    deputySupdt = "";

    effectiveRooms = await loadEffectiveRoomsForFrame(activeDate, activeShift);
    if (destroyed) return;

    unsubSeating?.();
    unsubDuty?.();
    unsubLock?.();

    unsubSeating = subscribeSeatingSummaryForFrame(activeDate, activeShift, ({ byRoom, totalCandidates }) => {
      if (destroyed) return;
      seatingSummaryByRoom = byRoom || {};
      totalFrameCandidates = totalCandidates || 0;
      onCounts?.({ students: totalFrameCandidates });
      hydrateDraftsFromSavedDuties();
      renderTable();
    });

    unsubDuty = subscribeDutyShift(activeDate, activeShift, ({ records, hasSaved }) => {
      if (destroyed) return;
      dutyRecords = records || [];
      onCounts?.({ staff: staffMaster.length });
      const badge = container.querySelector("#dutyBadge");
      badge.className = hasSaved ? "badge badge-base" : "badge badge-ov";
      badge.textContent = hasSaved ? `Saved (${dutyRecords.length})` : "No Duties Saved";
      hydrateDraftsFromSavedDuties();
      renderTable();
    });

    unsubLock = subscribeDutyLockState(activeDate, activeShift, (locked) => {
      if (destroyed) return;
      isLocked = Boolean(locked);
      applyLockState();
    });

    renderTable();
  }

  unsubStaff = subscribeCenterSection("staff", (raw) => {
    if (destroyed) return;
    staffMaster = listStaffMasterRecords(raw);
    onCounts?.({ staff: staffMaster.length });
    renderTopRoleDropdowns();
    renderTable();
  });

  if (window.mduPortal?.onFrameChange) {
    unsubFrame = window.mduPortal.onFrameChange((next) => {
      activeDate = normalizeDateISO(next.date) || activeDate;
      activeShift = next.shift || activeShift;
      bindFrame();
    });
  }

  bindFrame();

  return () => {
    destroyed = true;
    unsubStaff?.();
    unsubSeating?.();
    unsubDuty?.();
    unsubLock?.();
    unsubFrame?.();
  };
}
