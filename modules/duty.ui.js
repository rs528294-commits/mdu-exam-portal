import { ref, get, set, onValue } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { rtdb } from "../config/firebase-config.js";
import {
  getMyCentreCode,
  getMyUsername,
  normDateISO,
  normShift,
  isTruthy,
  makeFrameKey,
  normUser
} from "../services/center-db.service.js";
import { subscribeRoomsMaster } from "../services/rooms.service.js";
import { subscribeCenterSection } from "../services/center-db.service.js";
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
  const d = normDateISO(iso);
  const p = d.split("-");
  return p.length === 3 && p[0].length === 4 ? `${p[2]}-${p[1]}-${p[0]}` : d || "";
}

function isChiefOnly(r) {
  const s = String(r || "").toLowerCase();
  return s.includes("chief superintendent") || s.includes("supdt.-in-chief") || s.includes("supdt-in-chief");
}
function isCentreOnly(r) {
  const s = String(r || "").toLowerCase();
  return s.includes("center superintendent") || s.includes("centre superintendent") || s.includes("centre supdt");
}
function isCsAny(r) {
  return isChiefOnly(r) || isCentreOnly(r);
}
function isDsRole(r) {
  return String(r || "").toLowerCase().includes("deputy superintendent");
}
function isChiefClerk(r) {
  return String(r || "").toLowerCase().includes("chief clerk");
}
function normRole(r) {
  const s = String(r || "").trim();
  if (!s || s === "Asstt.") return "Assistant";
  return s;
}
function isExamRoom(rm) {
  const s = String(rm || "").trim().toLowerCase();
  return Boolean(s) && !["on duty", "control room", "supervision", "office / gate"].includes(s);
}
function printPriority(role) {
  const r = String(role || "").toLowerCase().trim();
  if (r.includes("deputy superintendent") || r.includes("dy. supdt")) return 1;
  if (r.includes("assistant") || r.includes("asstt")) return 2;
  if (r === "clerk" || r.includes("clerk")) return 3;
  if (r.includes("daftari") || r.includes("daftri")) return 4;
  if (r.includes("water")) return 5;
  if (r.includes("sweeper")) return 6;
  if (r.includes("chowkidar")) return 7;
  return 8;
}

const ROLES_LIST = [
  "Chief Superintendent",
  "Center Superintendent",
  "Deputy Superintendent",
  "Assistant",
  "Chief Clerk",
  "Clerk",
  "Daftari",
  "Waterman",
  "Sweeper",
  "Chowkidar"
];

export function mountDutyBoard(container, { username, frame, onCounts }) {
  let activeDate = normDateISO(frame?.date) || new Date().toISOString().slice(0, 10);
  let activeShift = normShift(frame?.shift || "Morning");
  let isLocked = false;
  let loadSeq = 0;

  let staffMaster = [];
  let roomsMaster = [];
  let seatingRecords = [];
  let shiftStrength = 0;

  let checkedMap = {};
  let roleMap = {};
  let roomMap = {};

  const userKey = normUser(username || getMyUsername() || "default");
  const placeKey = `mdu_exam_place_${userKey}`;

  let unsubStaff = null;
  let unsubRooms = null;
  let unsubLocks = null;
  let unsubFrame = null;
  let destroyed = false;

  container.innerHTML = `
    <style>
      .duty-box { display: flex; flex-direction: column; gap: 12px; }
      .duty-cmd-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 10px; background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 8px; padding: 12px; }
      .duty-table-box { max-height: 440px; overflow: auto; border: 1px solid #cbd5e1; border-radius: 8px; background: #fff; }
      .duty-strip { display: flex; flex-wrap: wrap; gap: 10px; justify-content: space-between; background: #fff; border: 1px solid #cbd5e1; border-radius: 8px; padding: 8px 12px; font-size: 13px; font-weight: 700; }
      .row-active { background: #f0fdf4; }
    </style>

    <div class="subbox row" style="justify-content:space-between;">
      <div class="row">
        <h3 style="margin:0;">4. Staff Duty Board (Form No. Ec-2(3))</h3>
        <span id="dutyFrameBadge" class="badge badge-base">${esc(fmtDate(activeDate))} (${esc(activeShift)})</span>
        <span id="dutyLockBadge" class="badge badge-base">Unlocked</span>
      </div>
      <div class="row">
        <input id="dutyDateInput" type="date" value="${esc(activeDate)}" />
        <select id="dutyShiftInput">
          <option value="Morning" ${activeShift === "Morning" ? "selected" : ""}>Morning</option>
          <option value="Evening" ${activeShift === "Evening" ? "selected" : ""}>Evening</option>
        </select>
        <button type="button" id="dutyLoadBtn" class="secondary">Load Data</button>
        <button type="button" id="dutySyncRoomsBtn" class="ghost">Sync Room Strength</button>
        <button type="button" id="dutySaveBtn">Save Duty Roster</button>
        <button type="button" id="dutyLockBtn" class="warn">Lock Module</button>
      </div>
    </div>

    <div id="dutyErr" class="err"></div>
    <div id="dutyOk" class="ok"></div>

    <div class="subbox row" style="justify-content:space-between;">
      <div>
        <b id="dutyStrengthText">Shift Candidates: 0</b>
        <span id="dutyRuleText" class="small" style="margin-left:10px;color:#0f766e;"></span>
      </div>
      <label class="small fw-bold">Place:
        <input id="dutyPlaceInput" type="text" value="Sampla" style="width:140px;" />
      </label>
    </div>

    <div class="duty-cmd-grid">
      <div>
        <label class="small fw-bold">1. Chief Supdt. / Supdt.-in-Chief:</label>
        <select id="cmdChiefSel" style="width:100%;margin-top:4px;"></select>
      </div>
      <div>
        <label class="small fw-bold">2. Centre Superintendent:</label>
        <select id="cmdCentreSel" style="width:100%;margin-top:4px;"></select>
      </div>
      <div>
        <label class="small fw-bold">3. Deputy Superintendent:</label>
        <select id="cmdDsSel" style="width:100%;margin-top:4px;"></select>
      </div>
    </div>

    <div class="duty-table-box">
      <table>
        <thead>
          <tr>
            <th style="width:70px;">On Shift?</th>
            <th>Staff Name</th>
            <th>Master Designation</th>
            <th>Effective Duty Role</th>
            <th>Assign Exam Room</th>
            <th style="width:120px;">Allotted Candidates</th>
          </tr>
        </thead>
        <tbody id="dutyTableBody"></tbody>
      </table>
    </div>

    <div id="dutySummaryStrip" class="duty-strip"></div>

    <div class="row" style="justify-content:center;margin-top:6px;">
      <button type="button" id="dutyPrintBtn">Print Official Form No. Ec-2(3) Chart</button>
    </div>
  `;

  const setErr = (m) => { container.querySelector("#dutyErr").textContent = m || ""; if (m) container.querySelector("#dutyOk").textContent = ""; };
  const setOk = (m) => { container.querySelector("#dutyOk").textContent = m || ""; if (m) container.querySelector("#dutyErr").textContent = ""; };

  const dateEl = container.querySelector("#dutyDateInput");
  const shiftEl = container.querySelector("#dutyShiftInput");
  const loadBtn = container.querySelector("#dutyLoadBtn");
  const placeEl = container.querySelector("#dutyPlaceInput");

  function roomSeatCount(roomName) {
    if (!roomName || !seatingRecords.length) return 0;
    const target = String(roomName).trim().toLowerCase();
    const set = new Set();
    seatingRecords.forEach((r) => {
      if (String(r.room || "").trim().toLowerCase() === target) {
        set.add(`${r.roll}_${r.code || ""}`);
      }
    });
    return set.size;
  }

  function defaultRole(masterDesig) {
    if (isDsRole(masterDesig)) return shiftStrength >= 31 ? "Deputy Superintendent" : "Assistant";
    return normRole(masterDesig);
  }

  function updateRuleBanner() {
    container.querySelector("#dutyStrengthText").textContent = `Shift Candidates: ${shiftStrength}`;
    container.querySelector("#dutyRuleText").textContent = shiftStrength <= 30
      ? "Rule: ≤ 30 Students → DS works as Assistant"
      : "Rule: ≥ 31 Students → Separate DS + Assistants";
  }

  function syncCommandDropdowns() {
    const opts = `<option value="">-- On Leave / None Assigned --</option>` +
      staffMaster.map((s) => `<option value="${esc(s.name)}">${esc(s.name)} (${esc(s.designation)})</option>`).join("");
    const chiefSel = container.querySelector("#cmdChiefSel");
    const centreSel = container.querySelector("#cmdCentreSel");
    const dsSel = container.querySelector("#cmdDsSel");
    chiefSel.innerHTML = opts; centreSel.innerHTML = opts; dsSel.innerHTML = opts;

    let cName = "", csName = "", dName = "";
    staffMaster.forEach((s) => {
      if (!checkedMap[s.name]) return;
      const eff = roleMap[s.name] || "";
      if (isChiefOnly(eff) && !cName) cName = s.name;
      else if (isCentreOnly(eff) && !csName) csName = s.name;
      else if (isDsRole(eff) && !dName) dName = s.name;
    });
    chiefSel.value = cName; centreSel.value = csName; dsSel.value = dName;
    chiefSel.disabled = centreSel.disabled = dsSel.disabled = isLocked;
  }

  function onCommandChange(kind, selectedName) {
    if (isLocked) return setErr("Duty module locked hai.");
    staffMaster.forEach((s) => {
      const cur = roleMap[s.name] || normRole(s.designation);
      if (kind === "CHIEF") {
        if (s.name === selectedName) { checkedMap[s.name] = true; roleMap[s.name] = "Chief Superintendent"; roomMap[s.name] = roomMap[s.name] || "Control Room"; }
        else if (isChiefOnly(cur) && isChiefOnly(s.designation)) { checkedMap[s.name] = false; roomMap[s.name] = ""; }
      } else if (kind === "CENTRE") {
        if (s.name === selectedName) { checkedMap[s.name] = true; roleMap[s.name] = "Center Superintendent"; roomMap[s.name] = roomMap[s.name] || "Control Room"; }
        else if (isCentreOnly(cur) && isCentreOnly(s.designation)) { checkedMap[s.name] = false; roomMap[s.name] = ""; }
      } else if (kind === "DS") {
        if (isCsAny(cur) && s.name !== selectedName) return;
        if (s.name === selectedName) { checkedMap[s.name] = true; roleMap[s.name] = shiftStrength >= 31 ? "Deputy Superintendent" : "Assistant"; roomMap[s.name] = roomMap[s.name] || (shiftStrength >= 31 ? "Supervision" : ""); }
        else if (isDsRole(s.designation)) { checkedMap[s.name] = false; roomMap[s.name] = ""; }
      }
    });
    syncCommandDropdowns();
    renderTable();
  }

  function renderSummaryStrip() {
    let chief = 0, centre = 0, ds = 0, asstt = 0, cc = 0, other = 0;
    staffMaster.forEach((s) => {
      if (!checkedMap[s.name]) return;
      const r = roleMap[s.name] || normRole(s.designation);
      if (isChiefOnly(r)) chief++;
      else if (isCentreOnly(r)) centre++;
      else if (isDsRole(r)) ds++;
      else if (isChiefClerk(r)) cc++;
      else if (r === "Assistant") asstt++;
      else other++;
    });
    container.querySelector("#dutySummaryStrip").innerHTML = `
      <span>Chief Supdt: ${chief}</span><span>Centre Supdt: ${centre}</span><span>Deputy Supdt: ${ds}</span>
      <span>Assistants: ${asstt}</span><span>Chief Clerk: ${cc}</span><span>Service Staff: ${other}</span>
    `;
  }

  function renderTable() {
    updateRuleBanner();
    const tbody = container.querySelector("#dutyTableBody");
    if (!staffMaster.length) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;color:#64748b;">No staff in Master Control.</td></tr>`;
      renderSummaryStrip();
      return;
    }

    const roomCounts = {};
    staffMaster.forEach((s) => {
      const rm = (roomMap[s.name] || "").trim();
      if (checkedMap[s.name] && isExamRoom(rm)) roomCounts[rm] = (roomCounts[rm] || 0) + 1;
    });

    const roomOpts = `<option value="">Select Room / Duty Area</option>
      <option value="Control Room">Control Room</option><option value="Supervision">Supervision</option><option value="Office / Gate">Office / Gate</option>` +
      roomsMaster.map((r) => {
        const cnt = roomSeatCount(r.roomName);
        return `<option value="${esc(r.roomName)}">${esc(r.roomName)}${cnt ? ` (${cnt} Cand.)` : ""}</option>`;
      }).join("");

    tbody.innerHTML = staffMaster.map((s, idx) => {
      const active = Boolean(checkedMap[s.name]);
      const eff = roleMap[s.name] || defaultRole(s.designation);
      const rm = (roomMap[s.name] || "").trim();
      const cnt = active && isExamRoom(rm) ? roomSeatCount(rm) : 0;
      const merged = active && isExamRoom(rm) && (roomCounts[rm] || 1) > 1;
      const roleOpts = ROLES_LIST.map((r) => `<option value="${esc(r)}" ${r === eff ? "selected" : ""}>${esc(r)}</option>`).join("");

      return `
        <tr class="${active ? "row-active" : ""}">
          <td style="text-align:center;"><input type="checkbox" class="d-chk" data-i="${idx}" ${active ? "checked" : ""} ${isLocked ? "disabled" : ""} /></td>
          <td><b>${esc(s.name)}</b> ${active && normRole(s.designation) !== eff ? '<span class="badge badge-ov">Acting</span>' : ""}</td>
          <td class="small">${esc(s.designation)}</td>
          <td><select class="d-role" data-i="${idx}" ${(!active || isLocked) ? "disabled" : ""}>${roleOpts}</select></td>
          <td><select class="d-room" data-i="${idx}" ${(!active || isLocked) ? "disabled" : ""}>${roomOpts}</select></td>
          <td style="text-align:center;">${active && isExamRoom(rm) ? `<span class="badge badge-base">${cnt}</span>${merged ? `<div class="small">Merged (${roomCounts[rm]})</div>` : ""}` : "-"}</td>
        </tr>
      `;
    }).join("");

    tbody.querySelectorAll(".d-room").forEach((sel) => {
      const s = staffMaster[Number(sel.dataset.i)];
      if (s && roomMap[s.name]) sel.value = roomMap[s.name];
    });

    tbody.querySelectorAll(".d-chk").forEach((el) => el.addEventListener("change", () => {
      if (isLocked) return;
      const s = staffMaster[Number(el.dataset.i)];
      checkedMap[s.name] = el.checked;
      if (!el.checked) roomMap[s.name] = "";
      syncCommandDropdowns(); renderTable();
    }));
    tbody.querySelectorAll(".d-role").forEach((el) => el.addEventListener("change", () => {
      if (isLocked) return;
      const s = staffMaster[Number(el.dataset.i)];
      roleMap[s.name] = el.value;
      syncCommandDropdowns(); renderTable();
    }));
    tbody.querySelectorAll(".d-room").forEach((el) => el.addEventListener("change", () => {
      if (isLocked) return;
      const s = staffMaster[Number(el.dataset.i)];
      roomMap[s.name] = el.value;
      renderTable();
    }));

    renderSummaryStrip();
  }

  async function saveDutyRoster() {
    if (isLocked) return setErr("Duty module locked hai.");
    const code = await getMyCentreCode();
    const fk = makeFrameKey(activeDate, activeShift);
    const assignments = {};
    staffMaster.forEach((s) => {
      if (!checkedMap[s.name]) return;
      assignments[s.name] = {
        room: roomMap[s.name] || "On Duty",
        role: roleMap[s.name] || defaultRole(s.designation),
        baseDesig: s.designation
      };
    });
    await set(ref(rtdb, `centers/${code}/duty/${fk}`), {
      username: username || getMyUsername(),
      date: activeDate,
      shift: activeShift,
      shiftStrength,
      assignments,
      updatedAt: new Date().toISOString()
    });
    setOk(`Duty roster saved (${Object.keys(assignments).length} staff).`);
  }

  function applyLock() {
    const b = container.querySelector("#dutyLockBadge");
    b.className = isLocked ? "badge badge-ov" : "badge badge-base";
    b.textContent = isLocked ? "Locked" : "Unlocked";
    container.querySelector("#dutyLockBtn").textContent = isLocked ? "Unlock Module" : "Lock Module";
    container.querySelector("#dutySaveBtn").disabled = isLocked;
    syncCommandDropdowns();
    renderTable();
  }

  async function bindFrame() {
    const seq = ++loadSeq;
    dateEl.value = activeDate;
    shiftEl.value = activeShift;
    container.querySelector("#dutyFrameBadge").textContent = `${fmtDate(activeDate)} (${activeShift})`;
    loadBtn.disabled = true; loadBtn.textContent = "Loading...";

    try {
      const code = await getMyCentreCode();
      const fk = makeFrameKey(activeDate, activeShift);
      const [dayData, savedSeat, dutySnap] = await Promise.all([
        loadExamDayStudents(activeDate, activeShift, username),
        loadSavedSeatingState(activeDate, activeShift, username),
        get(ref(rtdb, `centers/${code}/duty/${fk}`)).catch(() => null)
      ]);
      if (destroyed || seq !== loadSeq) return;

      shiftStrength = (dayData.students || []).length;
      seatingRecords = savedSeat.records || [];
      onCounts?.({ students: shiftStrength });

      const savedDuty = dutySnap?.exists() ? dutySnap.val()?.assignments || {} : {};
      const hasSaved = Object.keys(savedDuty).length > 0;

      checkedMap = {}; roleMap = {}; roomMap = {};
      let cDone = false, csDone = false, dDone = false;
      staffMaster.forEach((s) => {
        if (hasSaved && savedDuty[s.name]) {
          checkedMap[s.name] = true;
          roomMap[s.name] = savedDuty[s.name].room || "";
          roleMap[s.name] = savedDuty[s.name].role || defaultRole(s.designation);
        } else if (!hasSaved) {
          roleMap[s.name] = defaultRole(s.designation);
          if (isChiefOnly(s.designation) && !cDone) { cDone = true; checkedMap[s.name] = true; roomMap[s.name] = "Control Room"; }
          else if (isCentreOnly(s.designation) && !csDone) { csDone = true; checkedMap[s.name] = true; roomMap[s.name] = "Control Room"; }
          else if (isDsRole(s.designation) && !dDone) { dDone = true; checkedMap[s.name] = true; roomMap[s.name] = shiftStrength >= 31 ? "Supervision" : ""; }
        }
      });

      syncCommandDropdowns();
      renderTable();
    } finally {
      if (!destroyed && seq === loadSeq) { loadBtn.disabled = false; loadBtn.textContent = "Load Data"; }
    }
  }

  function printEc23() {
    const prof = window.mduPortal?.getProfile?.() || {};
    const college = prof.collegeName || "GOVT. COLLEGE SAMPLA";
    const centre = prof.centreCode || "819";
    const place = (placeEl.value || "Sampla").trim();

    const entries = staffMaster
      .filter((s) => checkedMap[s.name] && !isCsAny(roleMap[s.name]) && !isChiefClerk(roleMap[s.name]))
      .map((s, i) => ({ name: s.name, role: roleMap[s.name] || normRole(s.designation), room: (roomMap[s.name] || "").trim(), pr: printPriority(roleMap[s.name]), i }))
      .sort((a, b) => a.pr - b.pr || a.i - b.i);

    if (!entries.length) return setErr("Print ke liye koi eligible staff active nahi hai.");

    let rowsHtml = "";
    let i = 0;
    while (i < entries.length) {
      const cur = entries[i];
      let span = 1;
      if (isExamRoom(cur.room)) {
        while (i + span < entries.length && entries[i + span].room.toLowerCase() === cur.room.toLowerCase()) span++;
      }
      const cnt = isExamRoom(cur.room) ? roomSeatCount(cur.room) : 0;
      for (let k = 0; k < span; k++) {
        const r = entries[i + k];
        rowsHtml += `<tr>
          <td>${i + k + 1}</td><td style="text-align:left;"><b>${esc(r.name)}</b></td><td>${esc(r.role)}</td>
          ${k === 0 ? `<td rowspan="${span}"><b>${esc(r.room)}</b></td><td rowspan="${span}"><b>${isExamRoom(cur.room) && cnt ? cnt : ""}</b></td>` : ""}
          <td></td>
        </tr>`;
      }
      i += span;
    }

    const w = window.open("", "_blank");
    w.document.write(`<!DOCTYPE html><html><head><title>Form No. Ec-2(3)</title><style>@page{size:A4 portrait;margin:8mm;}body{font-family:Arial,sans-serif;color:#000;}table{width:100%;border-collapse:collapse;font-size:12px;text-align:center;}th,td{border:1.5px solid #000;padding:5px;}</style></head><body>
      <div style="display:flex;justify-content:space-between;font-size:11px;font-weight:700;"><span>Form No. Ec-2(3)</span><span>M.D.U. Rohtak</span></div>
      <h3 style="text-align:center;margin:4px 0;">MAHARSHI DAYANAND UNIVERSITY, ROHTAK</h3>
      <div style="font-size:13px;margin:8px 0;"><b>Centre:</b> ${esc(centre)} | <b>College:</b> ${esc(college)} | <b>Place:</b> ${esc(place)} | <b>Date:</b> ${esc(fmtDate(activeDate))} (${esc(activeShift)})</div>
      <table><thead><tr><th>Sr.</th><th>Name</th><th>Designation</th><th>Room</th><th>No. of Candidates</th><th>Signature</th></tr></thead><tbody>${rowsHtml}</tbody></table>
      <div style="display:flex;justify-content:space-between;margin-top:36px;font-weight:700;"><span>Date: ____________</span><span>Signature of Centre Supdt.</span></div>
      <script>setTimeout(()=>window.print(),300)<\/script></body></html>`);
    w.document.close();
  }

  try { placeEl.value = localStorage.getItem(placeKey) || "Sampla"; } catch (_) {}
  placeEl.addEventListener("input", () => { try { localStorage.setItem(placeKey, (placeEl.value || "Sampla").trim()); } catch (_) {} });

  loadBtn.addEventListener("click", () => { activeDate = normDateISO(dateEl.value) || activeDate; activeShift = normShift(shiftEl.value || activeShift); bindFrame(); });
  container.querySelector("#dutySyncRoomsBtn").addEventListener("click", async () => {
    const savedSeat = await loadSavedSeatingState(activeDate, activeShift, username);
    seatingRecords = savedSeat.records || [];
    renderTable();
    setOk(`Room strength synced (${seatingRecords.length} seats).`);
  });
  container.querySelector("#dutySaveBtn").addEventListener("click", saveDutyRoster);
  container.querySelector("#dutyLockBtn").addEventListener("click", async () => { await saveFrameModuleLock(activeDate, activeShift, "duty", !isLocked, username); });
  container.querySelector("#dutyPrintBtn").addEventListener("click", printEc23);

  container.querySelector("#cmdChiefSel").addEventListener("change", (e) => onCommandChange("CHIEF", e.target.value));
  container.querySelector("#cmdCentreSel").addEventListener("change", (e) => onCommandChange("CENTRE", e.target.value));
  container.querySelector("#cmdDsSel").addEventListener("change", (e) => onCommandChange("DS", e.target.value));

  unsubStaff = subscribeCenterSection("staff", (raw) => {
    if (destroyed) return;
    const tUser = normUser(username || getMyUsername());
    const list = Object.entries(raw || {})
      .map(([id, v]) => ({ id, name: String(v?.Name ?? v?.name ?? "").trim(), designation: String(v?.Designation ?? v?.designation ?? "Asstt.").trim(), username: String(v?.Username ?? v?.username ?? "").trim() }))
      .filter((x) => x.name && (!tUser || !x.username || normUser(x.username) === tUser));
    staffMaster = list;
    syncCommandDropdowns();
    renderTable();
  });

  unsubRooms = subscribeRoomsMaster((list) => { if (!destroyed) { roomsMaster = list || []; renderTable(); } }, username);
  unsubLocks = subscribeCenterSection("locks", (raw) => {
    if (destroyed) return;
    const fk = makeFrameKey(activeDate, activeShift).toLowerCase();
    const entry = raw && Object.entries(raw).find(([k]) => k.toLowerCase() === fk)?.[1];
    isLocked = isTruthy(entry?.duty ?? entry?.locked);
    applyLock();
  });

  if (window.mduPortal?.onFrameChange) {
    unsubFrame = window.mduPortal.onFrameChange((next) => {
      if (next.view && next.view !== "duty") return;
      activeDate = normDateISO(next.date) || activeDate;
      activeShift = normShift(next.shift || activeShift);
      bindFrame();
    });
  }

  bindFrame();

  return () => {
    destroyed = true;
    [unsubStaff, unsubRooms, unsubLocks, unsubFrame].forEach((fn) => fn?.());
  };
}
