import {
  buildSeatingRoomSummary,
  subscribeDutyShift,
  saveDutyAssignment,
  deleteDutyAssignment,
  clearDutyShift,
  listStaffMasterRecords
} from "../services/duty.service.js";
import { subscribeSeatingFrame, loadEffectiveRoomsForFrame, normalizeDateISO } from "../services/seating.service.js";
import { subscribeCenterSection } from "../services/center-db.service.js";
import { subscribeFrameLocks, saveFrameModuleLock, normalizeQpid } from "../services/master-control.service.js";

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

function isLockedFlag(entry) {
  if (entry === true || entry === 1) return true;
  if (!entry || typeof entry !== "object") return false;
  const v = entry.locked ?? entry.isLocked ?? entry.IsLocked;
  return v === true || v === 1 || String(v).toLowerCase() === "true" || String(v).toLowerCase() === "yes";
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
  "Clerk",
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
  let dutyRecords = [];

  let chiefSupdt = "";
  let centreSupdt = "";
  let deputySupdt = "";

  let rowDrafts = {};

  let unsubStaff = null;
  let unsubSeating = null;
  let unsubDuty = null;
  let unsubLocks = null;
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
      .duty-preview-box { margin-top: 14px; border: 1.5px solid #0f172a; border-radius: 8px; padding: 18px 26px; background: #fff; color: #000; font-family: "Times New Roman", Times, serif; }
      .duty-preview-box table { width: 100%; border-collapse: collapse; margin-top: 8px; font-size: 12.5px; }
      .duty-preview-box th, .duty-preview-box td { border: 1px solid #000; padding: 5px 7px; color: #000; background: #fff; }
    </style>

    <div class="subbox">
      <div class="duty-toolbar">
        <div class="row">
          <h3 style="margin:0;">Live Center Staff Assignment Chart (Form No. Ec-2(3))</h3>
          <span id="dutyBadge" class="badge badge-base">Loading...</span>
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
            <th style="width:125px;text-align:center;">Allotted Candidates</th>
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
        <span class="small" style="color:#64748b;">Deputy Supdt. #1 • Chief Supdt. &amp; Chief Clerk excluded from print</span>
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

  try { placeEl.value = localStorage.getItem(placeKey()) || "Sampla"; } catch (_) {}
  placeEl.addEventListener("input", () => {
    try { localStorage.setItem(placeKey(), placeEl.value.trim() || "Sampla"); } catch (_) {}
    renderOfficialPreview();
  });

  function totalStrength() {
    return Object.values(seatingSummaryByRoom).reduce((acc, r) => acc + (Number(r.seats) || 0), 0);
  }

  function isDeputyAssistantMode() {
    const tot = totalStrength();
    return tot > 0 && tot < 30;
  }

  function updateStrengthNote() {
    const tot = totalStrength();
    const noteEl = container.querySelector("#dutyStrengthRuleNote");
    if (tot > 0 && tot < 30) {
      noteEl.innerHTML = `<span style="color:#b45309;font-weight:700;">Strength ${tot} &lt; 30: Deputy Supdt. works as Assistant (no Deputy duty).</span>`;
    } else {
      noteEl.textContent = `Current Frame Strength: ${tot}. Strength < 30 par Deputy Supdt. Assistant ke roop mein kaam karega.`;
    }
  }

  function getRoomOptionsHtml(selectedRoom = "") {
    const names = [...new Set([
      ...effectiveRooms.map((r) => r.name),
      ...Object.values(seatingSummaryByRoom).map((s) => s.room)
    ])].filter(Boolean);

    return (
      `<option value="">On Duty / Select Room</option>` +
      names.map((n) => {
        const meta = seatingSummaryByRoom[n.trim().toLowerCase()];
        const tag = meta ? ` (${meta.seats})` : "";
        const sel = n === selectedRoom ? "selected" : "";
        return `<option value="${esc(n)}" ${sel}>${esc(n)}${esc(tag)}</option>`;
      }).join("")
    );
  }

  function renderTopRoleDropdowns() {
    const opts = (picked) =>
      `<option value="">-- Select --</option>` +
      staffMaster.map((s) => {
        const lbl = s.designation ? `${s.name} (${s.designation})` : s.name;
        return `<option value="${esc(s.name)}" ${s.name === picked ? "selected" : ""}>${esc(lbl)}</option>`;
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
      const masterMatch = staffMaster.find((m) => m.name.toLowerCase() === String(r.staffName || "").toLowerCase());
      const masterDesig = String(masterMatch?.designation || "").toLowerCase();

      if (roleLow.includes("chief superintendent")) chiefSupdt = r.staffName;
      else if (roleLow.includes("centre superintendent") || roleLow.includes("center superintendent")) centreSupdt = r.staffName;
      else if (roleLow.includes("deputy superintendent") || masterDesig.includes("deputy superintendent")) {
        deputySupdt = r.staffName;
      }

      if (r.staffName) {
        nextDrafts[r.staffName.toLowerCase()] = {
          id: r.id,
          onShift: true,
          role: r.role || "Assistant",
          room: r.room || "",
          beneficiaryId: r.beneficiaryId || masterMatch?.beneficiaryId || "",
          rollRange: r.rollRange || "",
          seats: r.seats || 0,
          codes: r.codes || []
        };
      }
    });

    rowDrafts = nextDrafts;
    renderTopRoleDropdowns();
  }

  function getEffectiveRoleForDraft(staffName, draft) {
    const isDeputyPicked = deputySupdt && deputySupdt.toLowerCase() === staffName.toLowerCase();
    if (isDeputyPicked) {
      return isDeputyAssistantMode() ? "Assistant" : "Deputy Superintendent";
    }
    return draft?.role || "Assistant";
  }

  function buildOfficialChartRows() {
    const deputyAsAssistant = isDeputyAssistantMode();
    const rows = [];

    // 1. Deputy Superintendent always first (if selected or present in master)
    if (deputySupdt) {
      const dKey = deputySupdt.toLowerCase();
      const dDraft = rowDrafts[dKey] || {};
      const meta = dDraft.room ? seatingSummaryByRoom[dDraft.room.trim().toLowerCase()] : null;
      rows.push({
        name: deputySupdt,
        designation: deputyAsAssistant ? "Assistant" : "Deputy Superintendent",
        room: dDraft.room || "On Duty",
        seats: meta?.seats ?? dDraft.seats ?? "",
        isDeputy: true
      });
    }

    // 2. Remaining on-shift staff (excluding Chief Supdt, Centre Supdt, Chief Clerk)
    staffMaster.forEach((s) => {
      const key = s.name.toLowerCase();
      if (deputySupdt && key === deputySupdt.toLowerCase()) return;
      const d = rowDrafts[key];
      if (!d?.onShift) return;
      const effRole = getEffectiveRoleForDraft(s.name, d);
      if (isExcludedFromEc23(effRole) || isExcludedFromEc23(s.designation)) return;

      const meta = d.room ? seatingSummaryByRoom[d.room.trim().toLowerCase()] : null;
      rows.push({
        name: s.name,
        designation: effRole,
        room: d.room || "On Duty",
        seats: meta?.seats ?? dDraftSeats(d),
        isDeputy: false
      });
    });

    return rows;
  }

  function dDraftSeats(d) {
    return d?.seats ? d.seats : "";
  }

  function buildOfficialChartHtml() {
    const prof = window.mduPortal?.getProfile() || {};
    const college = prof.collegeName || "GOVT. COLLEGE SAMPLA";
    const centre = prof.centreCode || "819";
    const place = placeEl.value.trim() || "Sampla";
    const rows = buildOfficialChartRows();

    const bodyHtml = rows.length
      ? rows.map((r, i) => `
          <tr>
            <td style="text-align:center;">${i + 1}</td>
            <td><b>${esc(r.name)}</b></td>
            <td>${esc(r.designation)}</td>
            <td style="text-align:center;">${esc(r.room)}</td>
            <td style="text-align:center;">${r.seats !== "" ? esc(r.seats) : ""}</td>
            <td style="width:135px;"></td>
          </tr>
        `).join("")
      : `<tr><td colspan="6" style="text-align:center;color:#64748b;">No shift staff assigned for ${esc(fmtDate(activeDate))} (${esc(activeShift)}).</td></tr>`;

    return `
      <div style="display:flex;justify-content:space-between;font-size:11px;font-weight:bold;">
        <span>Form No. Ec-2(3)</span>
        <span>L-916-80,000-M.D.U. Press _CTP</span>
      </div>
      <div style="text-align:center;font-weight:bold;font-size:17px;margin-top:2px;">MAHARSHI DAYANAND UNIVERSITY, ROHTAK</div>
      <div style="text-align:center;font-size:13px;margin-top:2px;">
        Daily Attendance Chart for the Supervisory Staff and Service Staff at
      </div>
      <div style="text-align:center;font-size:11px;margin:4px 0 10px;">
        Please prepare three copies (one for AR/DR Conduct, one for Bill, one for Supdt record).
      </div>
      <table style="margin-bottom:10px;">
        <tr>
          <td style="width:24%;"><b>Examination Centre No.</b></td>
          <td style="width:26%;"><b>${esc(centre)}</b></td>
          <td style="width:16%;"><b>Date</b></td>
          <td style="width:34%;"><b>${esc(fmtDate(activeDate))} (${esc(activeShift)})</b></td>
        </tr>
        <tr>
          <td><b>College</b></td>
          <td><b>${esc(college)}</b></td>
          <td><b>Place</b></td>
          <td><b>${esc(place)}</b></td>
        </tr>
      </table>
      <table>
        <thead>
          <tr>
            <th style="width:70px;text-align:center;">Serial No.</th>
            <th>Name</th>
            <th style="width:155px;">Designation</th>
            <th style="width:110px;text-align:center;">Room</th>
            <th style="width:120px;text-align:center;">No. of Candidates</th>
            <th style="width:135px;text-align:center;">Signature</th>
          </tr>
        </thead>
        <tbody>${bodyHtml}</tbody>
      </table>
      <div style="display:flex;justify-content:space-between;margin-top:42px;font-size:13px;font-weight:bold;">
        <span>Date:</span>
        <span>Signature of the Center Supdt.</span>
      </div>
    `;
  }

  function renderOfficialPreview() {
    container.querySelector("#dutyPreviewArea").innerHTML = buildOfficialChartHtml();
  }

  function renderTable() {
    const tbody = container.querySelector("#dutyTableBody");
    updateStrengthNote();

    if (!staffMaster.length) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;color:#64748b;">Staff Master mein koi record nahi hai.</td></tr>`;
      renderOfficialPreview();
      return;
    }

    let onShiftCount = 0;
    const rowsHtml = staffMaster.map((s) => {
      const key = s.name.toLowerCase();
      const draft = rowDrafts[key] || {
        onShift: false,
        role: s.designation || "Assistant",
        room: "",
        beneficiaryId: s.beneficiaryId || "",
        rollRange: "",
        seats: 0,
        codes: []
      };
      if (draft.onShift) onShiftCount++;

      const effRole = getEffectiveRoleForDraft(s.name, draft);
      const roomMeta = draft.room ? seatingSummaryByRoom[draft.room.trim().toLowerCase()] : null;
      const allotted = draft.onShift ? (roomMeta?.seats ?? draft.seats ?? 0) : 0;

      return `
        <tr class="${draft.onShift ? "" : "off-row"}">
          <td style="text-align:center;">
            <input type="checkbox" class="duty-onshift" data-staff="${esc(s.name)}" ${draft.onShift ? "checked" : ""} ${isLocked ? "disabled" : ""} />
          </td>
          <td><b>${esc(s.name)}</b></td>
          <td>${esc(s.designation || "-")}</td>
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

    tbody.innerHTML = rowsHtml;
    container.querySelector("#dutyShiftCandBadge").textContent = `Shift Candidates: ${onShiftCount}`;

    tbody.querySelectorAll(".duty-onshift").forEach((chk) =>
      chk.addEventListener("change", () => {
        const name = chk.dataset.staff;
        const key = name.toLowerCase();
        const master = staffMaster.find((x) => x.name.toLowerCase() === key);
        const cur = rowDrafts[key] || {
          role: master?.designation || "Assistant",
          room: "",
          beneficiaryId: master?.beneficiaryId || ""
        };
        rowDrafts[key] = { ...cur, onShift: chk.checked };
        renderTable();
      })
    );

    tbody.querySelectorAll(".duty-role-sel").forEach((sel) =>
      sel.addEventListener("change", () => {
        const key = sel.dataset.staff.toLowerCase();
        rowDrafts[key] = { ...(rowDrafts[key] || { onShift: true }), role: sel.value };
        renderOfficialPreview();
      })
    );

    tbody.querySelectorAll(".duty-room-sel").forEach((sel) =>
      sel.addEventListener("change", () => {
        const key = sel.dataset.staff.toLowerCase();
        const room = sel.value;
        const meta = seatingSummaryByRoom[room.trim().toLowerCase()];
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
    lockBtn.className = isLocked ? "secondary" : "warn";
    lockBtn.textContent = isLocked ? "Unlock Module" : "Lock Module";
    chiefSel.disabled = isLocked;
    centreSel.disabled = isLocked;
    deputySel.disabled = isLocked;
    container.querySelector("#dutySaveRosterBtn").disabled = isLocked;
    container.querySelector("#dutyClearBtn").disabled = isLocked;
    renderTable();
  }

  function syncRoomStrengthIntoDrafts() {
    let updated = 0;
    Object.values(rowDrafts).forEach((d) => {
      if (!d?.room) return;
      const meta = seatingSummaryByRoom[d.room.trim().toLowerCase()];
      if (meta) {
        d.rollRange = meta.rollRange || "";
        d.seats = meta.seats || 0;
        d.codes = meta.codes || [];
        updated++;
      }
    });
    renderTable();
    setOk(`Room strength synced (${updated} assigned rooms).`);
  }

  container.querySelector("#dutySyncBtn").addEventListener("click", syncRoomStrengthIntoDrafts);

  chiefSel.addEventListener("change", () => { chiefSupdt = chiefSel.value; renderOfficialPreview(); });
  centreSel.addEventListener("change", () => { centreSupdt = centreSel.value; renderOfficialPreview(); });
  deputySel.addEventListener("change", () => {
    deputySupdt = deputySel.value;
    if (deputySupdt) {
      const k = deputySupdt.toLowerCase();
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
        const m = staffMaster.find((x) => x.name === name);
        const d = rowDrafts[name.toLowerCase()] || {};
        await saveDutyAssignment(
          activeDate,
          activeShift,
          {
            id: `top_${role}_${name}`,
            role,
            room: d.room || "",
            staffName: name,
            beneficiaryId: m?.beneficiaryId || "",
            rollRange: d.rollRange || "",
            seats: d.seats || 0,
            codes: d.codes || []
          },
          username
        );
        savedNames.add(name.toLowerCase());
      }

      for (const s of staffMaster) {
        const key = s.name.toLowerCase();
        const d = rowDrafts[key];
        if (!d?.onShift) {
          if (d?.id) await deleteDutyAssignment(activeDate, activeShift, d.id);
          continue;
        }
        if (savedNames.has(key)) continue;
        const meta = d.room ? seatingSummaryByRoom[d.room.trim().toLowerCase()] : null;
        await saveDutyAssignment(
          activeDate,
          activeShift,
          {
            id: d.id || `duty_${s.name}`,
            role: getEffectiveRoleForDraft(s.name, d),
            room: d.room || "",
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
      @page { size: A4 portrait; margin: 12mm 14mm; }
      body { font-family: "Times New Roman", Times, serif; color: #000; margin: 0; padding: 2mm 4mm; }
      table { width: 100%; border-collapse: collapse; font-size: 12px; }
      th, td { border: 1px solid #000; padding: 6px; text-align: left; }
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
      .map((r) => `
        <div class="slip">
          <div><b>${esc(prof.collegeName || "GOVT. COLLEGE SAMPLA")} (${esc(prof.centreCode || "819")})</b> — Duty Slip</div>
          <div style="margin-top:6px;"><b>Date / Shift:</b> ${esc(fmtDate(activeDate))} (${esc(activeShift)}) | <b>Room:</b> ${esc(r.room || "On Duty")}</div>
          <div><b>Role:</b> ${esc(r.role)} | <b>Staff:</b> ${esc(r.staffName)} | <b>Ben ID:</b> ${esc(r.beneficiaryId || "-")}</div>
          <div><b>Seats:</b> ${esc(r.seats || 0)} | <b>Roll Range:</b> ${esc(r.rollRange || "-")} | <b>QPIDs:</b> ${esc((r.codes || []).join(", ") || "-")}</div>
        </div>
      `).join("");
    openPrint("Staff Duty Slips", slips);
  });

  container.querySelector("#dutyExcelBtn").addEventListener("click", () => {
    if (typeof window.XLSX === "undefined") return setErr("SheetJS (XLSX) load nahi hui.");
    const aoa = [
      ["Date", "Shift", "Place", "Chief Supdt", "Centre Supdt", "Deputy Supdt", "Staff Name", "Role", "Room", "Beneficiary ID", "Seats", "Roll Range", "QPIDs"],
      ...dutyRecords.map((r) => [
        fmtDate(activeDate),
        activeShift,
        placeEl.value || "Sampla",
        chiefSupdt,
        centreSupdt,
        deputySupdt,
        r.staffName,
        r.role,
        r.room || "On Duty",
        r.beneficiaryId || "",
        r.seats || 0,
        r.rollRange || "",
        (r.codes || []).join(", ")
      ])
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
    renderTable();

    unsubSeating?.();
    unsubDuty?.();
    unsubLocks?.();

    unsubSeating = subscribeSeatingFrame(activeDate, activeShift, (payload) => {
      if (destroyed) return;
      seatingSummaryByRoom = buildSeatingRoomSummary(payload);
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

    unsubLocks = subscribeFrameLocks(activeDate, activeShift, (locks) => {
      if (destroyed) return;
      isLocked = isLockedFlag(locks?.duty);
      applyLockState();
    });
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
    unsubLocks?.();
    unsubFrame?.();
  };
}
