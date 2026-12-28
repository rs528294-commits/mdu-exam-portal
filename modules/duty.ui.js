import { ref, get, set, update, onValue } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { rtdb } from "../config/firebase-config.js";
import {
  getMyCentreCode,
  getMyUsername,
  subscribeCenterSection,
  normDateISO,
  normShift,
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

function sanitizeDbKey(key) {
  return String(key ?? "")
    .trim()
    .replace(/[.#$/\[\]]/g, "_")
    .replace(/\s+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "") || "staff";
}

function normName(n) {
  return String(n ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}

function looseNameKey(n) {
  return normName(n)
    .replace(/\b(dr|sh|shri|smt|ms|mrs|mr|prof|er)\.?\s+/gi, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function normRoomKey(r) {
  const s = String(r ?? "")
    .toLowerCase()
    .replace(/^room[\s_]*(no\.?\:?)?[\s_]*/i, "")
    .replace(/[^a-z0-9]+/g, "")
    .trim();
  const m = s.match(/(\d+)/);
  return m ? `r${parseInt(m[1], 10)}` : s;
}

function normRole(r) {
  const s = String(r || "").trim();
  if (!s || s === "Asstt.") return "Assistant";
  if (s.toLowerCase() === "clerk") return "Centre Clerk";
  return s;
}

function isChiefOnly(r) {
  const x = String(r || "").toLowerCase();
  return x.includes("chief superintendent") || x.includes("supdt.-in-chief") || x.includes("supdt-in-chief");
}

function isCentreOnly(r) {
  const x = String(r || "").toLowerCase();
  return x.includes("center superintendent") || x.includes("centre superintendent") || x.includes("centre supdt");
}

function isCsRole(r) {
  return isChiefOnly(r) || isCentreOnly(r);
}

function isDsRole(r) {
  return String(r || "").toLowerCase().includes("deputy superintendent");
}

function isAssistantRole(r) {
  const x = String(r || "").toLowerCase().trim();
  return x.includes("assistant") || x.includes("asstt");
}

function isChiefClerk(r) {
  return String(r || "").toLowerCase().includes("chief clerk");
}

function isClerkRole(r) {
  const x = String(r || "").toLowerCase();
  return !isChiefClerk(x) && (x.includes("clerk") || x.includes("centre clerk") || x.includes("center clerk"));
}

function getSeniorityRank(designation) {
  const d = String(designation || "").toLowerCase().trim();
  if (isChiefOnly(d)) return 1;
  if (isCentreOnly(d)) return 2;
  if (isDsRole(d)) return 3;
  if (isAssistantRole(d)) return 4;
  if (isChiefClerk(d)) return 5;
  if (isClerkRole(d)) return 6;
  if (d.includes("daftari") || d.includes("daftri")) return 7;
  if (d.includes("water")) return 8;
  if (d.includes("sweeper")) return 9;
  if (d.includes("chowkidar")) return 10;
  return 11;
}

function sortStaffBySeniority(list) {
  return list
    .map((item, origIdx) => ({ item, origIdx, rank: getSeniorityRank(item.designation) }))
    .sort((a, b) => (a.rank - b.rank) || (a.origIdx - b.origIdx))
    .map((x) => x.item);
}

function isActualRoom(rm) {
  const v = String(rm || "").trim().toLowerCase();
  return Boolean(v) && v !== "on duty" && v !== "control room" && v !== "supervision" && v !== "office / gate";
}

function getPrintPriority(role) {
  const r = String(role || "").toLowerCase().trim();
  if (r.includes("deputy superintendent") || r.includes("dy. supdt")) return 1;
  if (isAssistantRole(r)) return 2;
  if (r === "clerk" || r.includes("centre clerk") || r.includes("center clerk")) return 3;
  if (r.includes("daftari") || r.includes("daftri")) return 4;
  if (r.includes("waterman") || r.includes("water")) return 5;
  if (r.includes("sweeper")) return 6;
  if (r.includes("chowkidar")) return 7;
  return 8;
}

function parseStaffListFromRaw(raw, targetUser) {
  if (!raw) return [];
  const entries = Array.isArray(raw) ? raw : typeof raw === "object" ? Object.values(raw) : [];
  const tUser = normUser(targetUser);
  const seen = new Set();
  const out = [];

  entries.forEach((s) => {
    if (!s || typeof s !== "object") return;
    const sUser = normUser(s.username ?? s.Username ?? "");
    if (tUser && sUser && sUser !== "undefined" && sUser !== tUser) return;

    const name = String(s.name ?? s.Name ?? s.staffName ?? s["Staff Name"] ?? "").replace(/\s+/g, " ").trim();
    if (!name) return;
    const key = normName(name);
    if (seen.has(key)) return;
    seen.add(key);

    const designation = normRole(String(s.designation ?? s.Designation ?? s.role ?? s.Role ?? "Assistant").trim());
    out.push({ name, designation });
  });

  return sortStaffBySeniority(out);
}

function extractDutyLock(raw, dateStr, shiftStr) {
  if (!raw || typeof raw !== "object") return false;
  const targetDate = normDateISO(dateStr);
  const targetShift = normShift(shiftStr).toLowerCase();
  const fk = `${targetDate}_${targetShift}`;

  const entry = Object.entries(raw).find(([k]) => String(k).trim().toLowerCase() === fk)?.[1];
  let frameLocked = null;
  if (entry && typeof entry === "object") {
    if (entry.duty && typeof entry.duty === "object") {
      frameLocked = entry.duty.locked === true || isTruthy(entry.duty.locked);
    } else if (entry.duty !== undefined) {
      frameLocked = entry.duty === true || isTruthy(entry.duty);
    }
  }

  const legacyLocked = Object.values(raw).some((item) => {
    if (!item || typeof item !== "object") return false;
    const mod = String(item.ModuleKey ?? item.moduleKey ?? "").trim().toLowerCase();
    const dt = normDateISO(item.Date ?? item.date ?? "");
    const sh = String(item.Shift ?? item.shift ?? "").trim().toLowerCase();
    const flag = item.IsLocked ?? item.isLocked ?? item.locked;
    return mod === "duty" && dt === targetDate && sh === targetShift && (flag === true || isTruthy(flag));
  });

  return Boolean(frameLocked === true || legacyLocked);
}

function parseDutyEntryValue(name, val) {
  if (typeof val === "object" && val !== null) {
    return {
      displayName: String(val.name ?? val.StaffName ?? name ?? "").trim(),
      room: String(val.room ?? val.RoomAssigned ?? val.Room ?? val.roomAssigned ?? "").trim(),
      role: normRole(val.role ?? val.EffectiveRole ?? val.Role ?? val.effectiveRole ?? ""),
      baseDesig: String(val.baseDesig ?? val.BaseDesignation ?? val.designation ?? val.Designation ?? "").trim()
    };
  }
  return { displayName: String(name ?? "").trim(), room: String(val || "").trim(), role: "", baseDesig: "" };
}

function parseDutyFromNode(node, targetDate, targetShift) {
  const dutyMap = {};
  let foundRecord = false;
  if (!node || typeof node !== "object") return { dutyMap, foundRecord };

  const assignContainer = node.assignments || node.dutyAssignments || node.records || node.rows;
  if (assignContainer && typeof assignContainer === "object") {
    foundRecord = true;
    if (Array.isArray(assignContainer)) {
      assignContainer.forEach((item) => {
        if (!item || typeof item !== "object") return;
        const n = item.name ?? item.StaffName ?? item.staffName ?? item["Staff Name"];
        const k = normName(n);
        if (!k) return;
        dutyMap[k] = parseDutyEntryValue(n, item);
      });
    } else {
      Object.entries(assignContainer).forEach(([name, val]) => {
        const k = normName(name);
        if (!k) return;
        dutyMap[k] = parseDutyEntryValue(name, val);
      });
    }
    return { dutyMap, foundRecord };
  }

  const walk = (obj) => {
    if (!obj || typeof obj !== "object") return;
    if (Array.isArray(obj)) return obj.forEach(walk);
    const name = obj.StaffName ?? obj.staffName ?? obj["Staff Name"] ?? obj.name;
    if (name) {
      const rDate = normDateISO(obj.Date ?? obj.date ?? obj.examDate ?? targetDate);
      const rShift = normShift(obj.Shift ?? obj.shift ?? targetShift);
      if (rDate === targetDate && rShift.toLowerCase() === targetShift.toLowerCase()) {
        foundRecord = true;
        const k = normName(name);
        dutyMap[k] = parseDutyEntryValue(name, obj);
      }
      return;
    }
    Object.values(obj).forEach(walk);
  };
  walk(node);
  return { dutyMap, foundRecord };
}

function extractSeatingRecordsFromRaw(raw, targetDate, targetShift) {
  if (!raw) return [];
  const list = [];
  const seen = new Set();
  const fkLower = makeFrameKey(targetDate, targetShift).toLowerCase();
  const tShiftLower = normShift(targetShift).toLowerCase();

  const pushRec = (r) => {
    if (!r || typeof r !== "object") return;
    const roll = String(r.roll ?? r.RollNumber ?? r.rollNo ?? "").trim();
    const code = String(r.code ?? r.PaperCode ?? r.paperCode ?? "").trim();
    const room = String(r.room ?? r.RoomNo ?? r.roomName ?? "").trim();
    if (!roll || !room) return;
    const uniq = `${normRoomKey(room)}__${roll}__${code}`;
    if (seen.has(uniq)) return;
    seen.add(uniq);
    list.push({
      roll,
      code,
      room,
      row: String(r.row ?? r.RowNo ?? "1"),
      bench: String(r.bench ?? r.BenchNo ?? "1")
    });
  };

  if (Array.isArray(raw)) {
    raw.forEach((item) => {
      if (!item || typeof item !== "object") return;
      const dt = normDateISO(item.Date ?? item.date ?? "");
      const sh = normShift(item.Shift ?? item.shift ?? "").toLowerCase();
      if ((!dt || dt === targetDate) && (!sh || sh === tShiftLower)) pushRec(item);
    });
    return list;
  }

  if (typeof raw === "object") {
    const recsNode = raw.records ?? raw.items;
    if (recsNode && typeof recsNode === "object") {
      if (Array.isArray(recsNode)) recsNode.forEach(pushRec);
      else Object.values(recsNode).forEach(pushRec);
      return list;
    }

    const matchedFrame = Object.entries(raw).find(([k]) => String(k).trim().toLowerCase() === fkLower)?.[1];
    if (matchedFrame && typeof matchedFrame === "object") {
      const recs = matchedFrame.records ?? matchedFrame.items ?? matchedFrame;
      if (Array.isArray(recs)) recs.forEach(pushRec);
      else if (typeof recs === "object") Object.values(recs).forEach(pushRec);
      if (list.length) return list;
    }

    const walk = (node) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) return node.forEach(walk);
      const hasSeat = (node.RollNumber ?? node.roll) !== undefined && (node.RoomNo ?? node.room) !== undefined;
      if (hasSeat) {
        const dt = normDateISO(node.Date ?? node.date ?? "");
        const sh = normShift(node.Shift ?? node.shift ?? "").toLowerCase();
        if (dt === targetDate && sh === tShiftLower) pushRec(node);
        return;
      }
      Object.values(node).forEach(walk);
    };
    walk(raw);
  }
  return list;
}

export function mountDutyBoard(container, { username, frame, onCounts }) {
  let activeDate = normDateISO(frame?.date) || new Date().toISOString().slice(0, 10);
  let activeShift = normShift(frame?.shift || "Morning");
  let isLocked = false;
  let lastLocksRaw = null;
  let loadSeq = 0;

  let staffMaster = [];
  let roomsMaster = [];
  let seatingRecords = [];
  let shiftStrength = 0;
  let hasSavedDuty = false;

  let checkedMap = {};
  let roomMap = {};
  let roleMap = {};

  let unsubStaff = null;
  let unsubRooms = null;
  let unsubLocks = null;
  let unsubFrame = null;
  let destroyed = false;

  const userKey = normUser(username || getMyUsername() || "default");
  const placeKey = `mdu_exam_place_${userKey}`;

  container.innerHTML = `
    <style>
      .duty-cmd-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 10px; margin: 10px 0; }
      .duty-table-wrap { max-height: 420px; overflow: auto; border: 1px solid #cbd5e1; border-radius: 8px; background: #fff; }
      .duty-table-wrap th { position: sticky; top: 0; background: #0f172a; color: #fff; z-index: 2; }
      .duty-chk { width: 17px; height: 17px; cursor: pointer; }
      .duty-preview-box { width: 210mm; max-width: 100%; margin: 16px auto 0 auto; border: 1.5px solid #000; background: #fff; color: #000; padding: 24px 28px; box-sizing: border-box; font-family: Arial, sans-serif; }
      .duty-sheet-top { display: flex; justify-content: space-between; font-size: 12px; font-weight: 700; }
      .duty-sheet-title { text-align: center; margin: 8px 0 3px 0; font-family: "Times New Roman", serif; font-size: 22px; font-weight: 700; }
      .duty-sheet-sub { text-align: center; font-size: 14px; font-weight: 700; margin-bottom: 14px; }
      .duty-sheet-meta { font-size: 15px; line-height: 1.85; margin-bottom: 16px; }
      .duty-sheet-meta .duty-ul { display: inline-block; border-bottom: 1px dashed #000; font-weight: 700; text-align: center; padding: 0 6px; }
      .duty-preview-box table { width: 100%; border-collapse: collapse; font-size: 13px; text-align: center; border: 2px solid #000; }
      .duty-preview-box th, .duty-preview-box td { border: 1.5px solid #000; padding: 6px 8px; }
      .duty-sign-row { display: flex; justify-content: space-between; margin-top: 84px; padding-top: 12px; font-size: 15px; font-weight: 700; }
    </style>

    <div class="subbox row" style="justify-content:space-between;">
      <div class="row">
        <h3 style="margin:0;">4. Staff Duty Board (Ec-2(3))</h3>
        <span id="dutyFrameBadge" class="badge badge-base">${esc(fmtDate(activeDate))} (${esc(activeShift)})</span>
        <span id="dutyLockBadge" class="badge badge-base">Unlocked</span>
        <span id="dutySaveBadge" class="badge badge-base">Not Saved</span>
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
        <b id="dutyStrengthText">Shift Candidates: 0</b> &nbsp;|&nbsp;
        <span id="dutyRuleText" class="small">Rule: ≤ 30 = DS as Assistant | ≥ 31 = Separate DS</span>
      </div>
      <div class="row">
        <label class="small fw-bold">Place:
          <input id="dutyPlaceInput" style="width:140px;" />
        </label>
        <button type="button" id="dutyPrintBtn" class="secondary">Print Ec-2(3)</button>
      </div>
    </div>

    <div class="duty-cmd-grid">
      <div class="subbox">
        <label class="small fw-bold">1. Chief Supdt. / Supdt.-in-Chief</label>
        <select id="dutyChiefSelect" style="width:100%;"></select>
      </div>
      <div class="subbox">
        <label class="small fw-bold">2. Centre Superintendent</label>
        <select id="dutyCentreSelect" style="width:100%;"></select>
      </div>
      <div class="subbox">
        <label class="small fw-bold">3. Deputy Superintendent</label>
        <select id="dutyDsSelect" style="width:100%;"></select>
      </div>
    </div>

    <div class="duty-table-wrap" id="dutyTableWrap"></div>
    <div id="dutyRoleSummary" class="subbox row" style="justify-content:space-between;margin-top:8px;"></div>

    <div class="duty-preview-box" id="dutyPreviewArea"></div>
  `;

  const setErr = (m) => { container.querySelector("#dutyErr").textContent = m || ""; if (m) container.querySelector("#dutyOk").textContent = ""; };
  const setOk = (m) => { container.querySelector("#dutyOk").textContent = m || ""; if (m) container.querySelector("#dutyErr").textContent = ""; };

  const dateEl = container.querySelector("#dutyDateInput");
  const shiftEl = container.querySelector("#dutyShiftInput");
  const placeEl = container.querySelector("#dutyPlaceInput");

  try { placeEl.value = localStorage.getItem(placeKey) || "Sampla"; } catch (_) {}

  function defaultRole(desig, strength) {
    if (isDsRole(desig)) return strength >= 31 ? "Deputy Superintendent" : "Assistant";
    return normRole(desig);
  }

  function roomSeatCount(roomName) {
    if (!roomName || !seatingRecords.length) return 0;
    const tKey = normRoomKey(roomName);
    if (!tKey) return 0;
    const seen = new Set();
    seatingRecords.forEach((r) => {
      if (normRoomKey(r.room) === tKey) {
        const roll = String(r.roll ?? r.RollNumber ?? "").trim();
        const codeVal = String(r.code ?? r.PaperCode ?? "").trim();
        const rowVal = String(r.row ?? r.RowNo ?? "").trim();
        const benchVal = String(r.bench ?? r.BenchNo ?? "").trim();
        seen.add(roll ? `${roll}_${codeVal}` : `${rowVal}_${benchVal}`);
      }
    });
    return seen.size;
  }

  function resolveRoomOptionValue(rm) {
    const clean = String(rm || "").trim();
    if (!clean) return "";
    const rk = normRoomKey(clean);
    const match = roomsMaster.find((r) => normRoomKey(r.roomName) === rk);
    return match ? match.roomName : clean;
  }

  function applyLockBadge() {
    const b = container.querySelector("#dutyLockBadge");
    b.className = isLocked ? "badge badge-ov" : "badge badge-base";
    b.textContent = isLocked ? "Locked" : "Unlocked";
    container.querySelector("#dutyLockBtn").textContent = isLocked ? "Unlock Module" : "Lock Module";
    container.querySelector("#dutySaveBtn").disabled = isLocked;
    ["#dutyChiefSelect", "#dutyCentreSelect", "#dutyDsSelect"].forEach((s) => {
      container.querySelector(s).disabled = isLocked;
    });
    const sb = container.querySelector("#dutySaveBadge");
    sb.textContent = hasSavedDuty ? (isLocked ? "Saved & Locked" : "Saved in RTDB") : "Not Saved";
    sb.className = hasSavedDuty ? "badge badge-base" : "badge badge-ov";
  }

  function syncCommandDropdowns() {
    const opts = `<option value="">-- On Leave / None Assigned --</option>` +
      staffMaster.map((s) => `<option value="${esc(s.name)}">${esc(s.name)} (${esc(s.designation)})</option>`).join("");

    const cSel = container.querySelector("#dutyChiefSelect");
    const mSel = container.querySelector("#dutyCentreSelect");
    const dSel = container.querySelector("#dutyDsSelect");
    cSel.innerHTML = opts; mSel.innerHTML = opts; dSel.innerHTML = opts;

    let chief = "", centre = "", ds = "";
    staffMaster.forEach((s) => {
      const k = normName(s.name);
      if (!checkedMap[k]) return;
      const r = roleMap[k] || "";
      if (isChiefOnly(r) && !chief) chief = s.name;
      else if (isCentreOnly(r) && !centre) centre = s.name;
      else if (isDsRole(r) && !ds) ds = s.name;
    });
    cSel.value = chief; mSel.value = centre; dSel.value = ds;
  }

  function applyCommandChoice(type, name) {
    if (isLocked) return setErr("Duty module locked hai.");
    const targetK = normName(name);
    staffMaster.forEach((s) => {
      const k = normName(s.name);
      const cur = roleMap[k] || normRole(s.designation);
      if (type === "CHIEF") {
        if (k === targetK) { checkedMap[k] = true; roleMap[k] = "Chief Superintendent"; roomMap[k] = roomMap[k] || "Control Room"; }
        else if (isChiefOnly(cur) && isChiefOnly(s.designation)) { checkedMap[k] = false; roomMap[k] = ""; }
      } else if (type === "CENTRE") {
        if (k === targetK) { checkedMap[k] = true; roleMap[k] = "Center Superintendent"; roomMap[k] = roomMap[k] || "Control Room"; }
        else if (isCentreOnly(cur) && isCentreOnly(s.designation)) { checkedMap[k] = false; roomMap[k] = ""; }
      } else if (type === "DS") {
        if (k === targetK) { checkedMap[k] = true; roleMap[k] = shiftStrength >= 31 ? "Deputy Superintendent" : "Assistant"; roomMap[k] = roomMap[k] || (shiftStrength >= 31 ? "Supervision" : ""); }
        else if (isDsRole(cur) && isDsRole(s.designation)) { checkedMap[k] = false; roomMap[k] = ""; }
      }
    });
    renderAll();
  }

  const ROLES = ["Chief Superintendent", "Center Superintendent", "Deputy Superintendent", "Assistant", "Chief Clerk", "Centre Clerk", "Daftari", "Waterman", "Sweeper", "Chowkidar"];

  function buildEc23Html() {
    const prof = window.mduPortal?.getProfile?.() || {};
    const college = (prof.collegeName || "GOVT. COLLEGE SAMPLA").toUpperCase();
    const centre = prof.centreCode || "819";
    const place = (placeEl.value || "Sampla").trim();
    const dispDate = fmtDate(activeDate);

    const entries = staffMaster
      .filter((s) => {
        const k = normName(s.name);
        return checkedMap[k] && !isCsRole(roleMap[k] || s.designation) && !isChiefClerk(roleMap[k] || s.designation);
      })
      .map((s, idx) => {
        const k = normName(s.name);
        const effRole = normRole(roleMap[k] || defaultRole(s.designation, shiftStrength));
        return {
          name: s.name,
          effRole,
          isAssistant: isAssistantRole(effRole),
          room: (roomMap[k] || "").trim(),
          pri: getPrintPriority(effRole),
          idx
        };
      })
      .sort((a, b) => a.pri - b.pri || a.idx - b.idx);

    let rowsHtml = "";
    const done = new Set();
    let sr = 1;

    entries.forEach((e, i) => {
      if (done.has(i)) return;

      // Merge Room & Candidates columns only for Assistant teachers sharing the same actual room
      const group = [e];
      done.add(i);
      if (e.isAssistant && isActualRoom(e.room)) {
        const eRoomKey = normRoomKey(e.room);
        for (let j = i + 1; j < entries.length; j++) {
          if (
            !done.has(j) &&
            entries[j].isAssistant &&
            isActualRoom(entries[j].room) &&
            normRoomKey(entries[j].room) === eRoomKey
          ) {
            done.add(j);
            group.push(entries[j]);
          }
        }
      }

      const canMergeRoom = e.isAssistant && isActualRoom(e.room) && group.length > 1;
      const candVal = e.isAssistant && isActualRoom(e.room) ? (roomSeatCount(e.room) || "") : "";

      group.forEach((g, k) => {
        const roomTd = canMergeRoom
          ? (k === 0 ? `<td rowspan="${group.length}"><b>${esc(g.room)}</b></td>` : "")
          : `<td><b>${esc(g.room || "On Duty")}</b></td>`;
        const candTd = canMergeRoom
          ? (k === 0 ? `<td rowspan="${group.length}"><b>${candVal}</b></td>` : "")
          : `<td><b>${candVal}</b></td>`;

        rowsHtml += `<tr style="height:40px;"><td><b>${sr++}</b></td><td style="text-align:left;padding-left:8px;"><b>${esc(g.name)}</b></td><td>${esc(g.effRole)}</td>${roomTd}${candTd}<td></td></tr>`;
      });
    });

    return `
      <div class="duty-sheet-top">
        <span>Form No. Ec-2(3)</span><span>L-916-80,000-M.D.U. Press CTP</span>
      </div>
      <h3 class="duty-sheet-title">MAHARSHI DAYANAND UNIVERSITY, ROHTAK</h3>
      <div class="duty-sheet-sub">Daily Attendance Chart for the Supervisory Staff and Service Staff at</div>
      <div class="duty-sheet-meta">
        <div>Examination Centre No. <span class="duty-ul" style="min-width:120px;">${esc(centre)}</span> &nbsp; College <span class="duty-ul" style="min-width:250px;">${esc(college)}</span></div>
        <div>Place <span class="duty-ul" style="min-width:180px;">${esc(place)}</span></div>
        <div style="font-size:12.5px;">Please prepare three copies (one for AR/DR Conduct, one for Bill, one for Supdt record).</div>
        <div>Date <span class="duty-ul" style="min-width:190px;">${esc(dispDate)} (${esc(activeShift)})</span></div>
      </div>
      <table>
        <thead><tr><th>Serial No.</th><th>Name</th><th>Designation</th><th>Room</th><th>No. of Candidates</th><th>Signature</th></tr></thead>
        <tbody>${rowsHtml || '<tr><td colspan="6" style="padding:14px;">No staff marked on duty.</td></tr>'}</tbody>
      </table>
      <div class="duty-sign-row">
        <span>Date : ...................................</span><span>Signature of the Center Supdt.</span>
      </div>
    `;
  }

  function renderAll() {
    applyLockBadge();
    syncCommandDropdowns();
    container.querySelector("#dutyStrengthText").textContent = `Shift Candidates: ${shiftStrength}`;
    container.querySelector("#dutyRuleText").textContent = shiftStrength <= 30
      ? "Rule: ≤ 30 Students = DS as Assistant"
      : "Rule: ≥ 31 Students = Separate DS + Assistants";

    const roomNames = new Set(roomsMaster.map((r) => r.roomName));
    const roomLabelByKey = new Map();
    roomsMaster.forEach((r) => roomLabelByKey.set(normRoomKey(r.roomName), r.roomName));

    seatingRecords.forEach((rec) => {
      const clean = String(rec?.room || "").trim();
      if (!clean) return;
      const rk = normRoomKey(clean);
      if (!roomLabelByKey.has(rk)) {
        const display = /^room\b/i.test(clean) ? clean : `Room No. ${clean}`;
        roomLabelByKey.set(rk, display);
        roomNames.add(display);
      }
    });

    Object.values(roomMap).forEach((rm) => {
      const clean = String(rm || "").trim();
      if (clean && !["Control Room", "Supervision", "Office / Gate"].includes(clean)) {
        const rk = normRoomKey(clean);
        if (!roomLabelByKey.has(rk)) {
          roomLabelByKey.set(rk, clean);
          roomNames.add(clean);
        }
      }
    });

    const sortedRoomNames = [...roomNames].sort((a, b) => {
      const na = parseInt(String(a).replace(/\D+/g, ""), 10) || 0;
      const nb = parseInt(String(b).replace(/\D+/g, ""), 10) || 0;
      return na - nb || String(a).localeCompare(String(b));
    });

    const roomOpts = `<option value="">Select Room / Duty Area</option>` +
      ["Control Room", "Supervision", "Office / Gate"].map((x) => `<option value="${x}">${x}</option>`).join("") +
      sortedRoomNames.map((rn) => `<option value="${esc(rn)}">${esc(rn)} (${roomSeatCount(rn)} Cand.)</option>`).join("");

    const wrap = container.querySelector("#dutyTableWrap");
    if (!staffMaster.length) {
      wrap.innerHTML = `<div style="padding:14px;color:#64748b;">No staff in Staff Master.</div>`;
    } else {
      wrap.innerHTML = `
        <table>
          <thead><tr><th>On Shift?</th><th>Staff Name</th><th>Master Designation</th><th>Effective Duty Role</th><th>Assign Exam Room</th><th>Allotted</th></tr></thead>
          <tbody>
            ${staffMaster.map((s, idx) => {
              const k = normName(s.name);
              const active = Boolean(checkedMap[k]);
              const eff = normRole(roleMap[k] || defaultRole(s.designation, shiftStrength));
              const rm = resolveRoomOptionValue(roomMap[k] || "");
              const showCand = active && isAssistantRole(eff) && isActualRoom(rm);
              const cnt = showCand ? roomSeatCount(rm) : 0;
              return `
                <tr class="${active ? "memo-row-stray" : ""}">
                  <td style="text-align:center;"><input type="checkbox" class="duty-chk dt-act" data-i="${idx}" ${active ? "checked" : ""} ${isLocked ? "disabled" : ""} /></td>
                  <td style="text-align:left;"><b>${esc(s.name)}</b></td>
                  <td>${esc(s.designation)}</td>
                  <td><select class="dt-role" data-i="${idx}" ${!active || isLocked ? "disabled" : ""}>${ROLES.map((r) => `<option value="${r}" ${eff === r ? "selected" : ""}>${r}</option>`).join("")}</select></td>
                  <td><select class="dt-room" data-i="${idx}" data-val="${esc(rm)}" ${!active || isLocked ? "disabled" : ""}>${roomOpts}</select></td>
                  <td>${showCand ? `<b>${cnt}</b>` : "-"}</td>
                </tr>
              `;
            }).join("")}
          </tbody>
        </table>
      `;
      wrap.querySelectorAll(".dt-room").forEach((sel) => { if (sel.dataset.val) sel.value = sel.dataset.val; });
      wrap.querySelectorAll(".dt-act").forEach((c) => c.addEventListener("change", () => {
        const k = normName(staffMaster[Number(c.dataset.i)].name);
        checkedMap[k] = c.checked;
        if (!c.checked) roomMap[k] = "";
        renderAll();
      }));
      wrap.querySelectorAll(".dt-role").forEach((sel) => cChange(sel, "role"));
      wrap.querySelectorAll(".dt-room").forEach((sel) => cChange(sel, "room"));
    }

    function cChange(sel, kind) {
      sel.addEventListener("change", () => {
        const k = normName(staffMaster[Number(sel.dataset.i)].name);
        if (kind === "role") roleMap[k] = sel.value;
        else roomMap[k] = sel.value;
        renderAll();
      });
    }

    let chief = 0, centre = 0, ds = 0, asstt = 0, cc = 0, other = 0;
    staffMaster.forEach((s) => {
      const k = normName(s.name);
      if (!checkedMap[k]) return;
      const r = normRole(roleMap[k] || defaultRole(s.designation, shiftStrength));
      if (isChiefOnly(r)) chief++; else if (isCentreOnly(r)) centre++; else if (isDsRole(r)) ds++;
      else if (isChiefClerk(r)) cc++; else if (isAssistantRole(r)) asstt++; else other++;
    });
    container.querySelector("#dutyRoleSummary").innerHTML = `
      <span>Chief: <b>${chief}</b></span><span>Centre: <b>${centre}</b></span><span>DS: <b>${ds}</b></span>
      <span>Assistants: <b>${asstt}</b></span><span>Chief Clerk: <b>${cc}</b></span><span>Service: <b>${other}</b></span>
    `;
    container.querySelector("#dutyPreviewArea").innerHTML = buildEc23Html();
  }

  async function loadStaffFallback(code) {
    const paths = [`centers/${code}/staff`, `centers/${code}/staffMaster`, `centers/${code}/Staff_Master`, `centers/${code}/masters/staff`];
    for (const p of paths) {
      const snap = await get(ref(rtdb, p)).catch(() => null);
      if (snap?.exists()) {
        const list = parseStaffListFromRaw(snap.val(), username);
        if (list.length) return list;
      }
    }
    return [];
  }

  async function loadSavedDutyForFrame(code, dateStr, shiftStr) {
    const targetDate = normDateISO(dateStr);
    const fkLower = makeFrameKey(targetDate, shiftStr).toLowerCase();
    const paths = [
      `centers/${code}/dutyPlans`,
      `centers/${code}/Duty_State_Store`,
      `centers/${code}/duty_state_store`,
      `centers/${code}/duty`,
      `centers/${code}/duties`,
      `centers/${code}/dutyRoster`,
      `centers/${code}/duty_roster`
    ];
    const snaps = await Promise.all(paths.map((p) => get(ref(rtdb, p)).catch(() => null)));

    const combined = {};
    let foundAny = false;

    const mergeRes = (res) => {
      if (res.foundRecord) foundAny = true;
      Object.entries(res.dutyMap || {}).forEach(([k, v]) => {
        if (!combined[k]) combined[k] = v;
      });
    };

    snaps.forEach((snap) => {
      if (!snap?.exists()) return;
      const val = snap.val();
      if (!val || typeof val !== "object") return;

      if (Array.isArray(val)) {
        mergeRes(parseDutyFromNode(val, targetDate, shiftStr));
        return;
      }

      const matchedEntries = Object.entries(val).filter(([k]) => {
        const kl = String(k).trim().toLowerCase().replace(/-/g, "_");
        const t = fkLower.replace(/-/g, "_");
        return kl === t || kl.startsWith(t + "_");
      });

      matchedEntries.forEach(([, node]) => mergeRes(parseDutyFromNode(node, targetDate, shiftStr)));
      if (!matchedEntries.length) mergeRes(parseDutyFromNode(val, targetDate, shiftStr));
    });

    return { dutyMap: combined, foundRecord: foundAny };
  }

  async function loadSeatingFallback(code, dateStr, shiftStr, dayData) {
    const lookup = { byRollCode: dayData?.byRollCode, byCode: dayData?.byCode };
    const saved = await loadSavedSeatingState(dateStr, shiftStr, username, lookup).catch(() => null);
    if (Array.isArray(saved?.records) && saved.records.length) return saved.records;

    const targetDate = normDateISO(dateStr);
    const targetShiftLower = normShift(shiftStr).toLowerCase();
    const fk = makeFrameKey(dateStr, shiftStr);
    const fkLower = fk.toLowerCase();

    const candidatePaths = [
      `centers/${code}/seatingPlans/${fk}`,
      `centers/${code}/seatingPlans/${fkLower}`,
      `centers/${code}/seatingPlans/${targetDate}_${targetShiftLower}`,
      `centers/${code}/seatingPlans`,
      `centers/${code}/Seating_State_Store/${fk}`,
      `centers/${code}/Seating_State_Store`,
      `centers/${code}/seating_state_store/${fk}`,
      `centers/${code}/seating_state_store`
    ];

    const snaps = await Promise.all(candidatePaths.map((p) => get(ref(rtdb, p)).catch(() => null)));
    const out = [];
    const seen = new Set();

    const addSeat = (r, dtHint = "", shHint = "", allowUnlabeledFrame = false) => {
      if (!r || typeof r !== "object") return;
      const dt = normDateISO(r.Date ?? r.date ?? r.examDate ?? dtHint ?? "");
      const shRaw = r.Shift ?? r.shift ?? shHint ?? "";
      const sh = shRaw ? normShift(shRaw).toLowerCase() : "";

      if (!allowUnlabeledFrame) {
        if (dt && dt !== targetDate) return;
        if (sh && sh !== targetShiftLower) return;
      }

      const roll = String(r.roll ?? r.RollNumber ?? r.rollNo ?? r.Roll ?? "").trim();
      const codeVal = String(r.code ?? r.PaperCode ?? r.paperCode ?? r.Code ?? "").trim();
      const room = String(r.room ?? r.RoomNo ?? r.roomName ?? r.Room ?? "").trim();
      if (!roll || !room) return;

      const uniq = `${normRoomKey(room)}__${roll}__${codeVal}`;
      if (seen.has(uniq)) return;
      seen.add(uniq);
      out.push({
        roll,
        code: codeVal,
        room,
        row: String(r.row ?? r.RowNo ?? "1"),
        bench: String(r.bench ?? r.BenchNo ?? "1")
      });
    };

    const walkAny = (node, dtHint = "", shHint = "", allowUnlabeled = false) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) {
        node.forEach((item) => walkAny(item, dtHint, shHint, allowUnlabeled));
        return;
      }

      const hasSeat =
        (node.roll ?? node.RollNumber ?? node.rollNo ?? node.Roll) !== undefined &&
        (node.room ?? node.RoomNo ?? node.roomName ?? node.Room) !== undefined;
      if (hasSeat) {
        addSeat(node, dtHint, shHint, allowUnlabeled);
        return;
      }

      if (Array.isArray(node.records)) {
        const dt = normDateISO(node.date ?? node.Date ?? dtHint);
        const sh = normShift(node.shift ?? node.Shift ?? shHint).toLowerCase();
        if (allowUnlabeled || ((!dt || dt === targetDate) && (!sh || sh === targetShiftLower))) {
          node.records.forEach((item) => addSeat(item, dt || dtHint, sh || shHint, true));
        }
        return;
      }

      Object.entries(node).forEach(([k, v]) => {
        if (!v || typeof v !== "object") return;
        const kl = String(k).trim().toLowerCase();
        const isTargetFrameKey =
          kl === fkLower ||
          kl === `${targetDate}_${targetShiftLower}` ||
          kl.startsWith(fkLower + "_");

        if (isTargetFrameKey) {
          walkAny(v, targetDate, targetShiftLower, true);
        } else {
          // Only descend if key looks like a date/shift matching target, or a generic container
          const looksLikeOtherFrame = /^\d{4}-\d{2}-\d{2}[_|-]/.test(kl);
          if (!looksLikeOtherFrame) {
            walkAny(v, dtHint, shHint, allowUnlabeled);
          }
        }
      });
    };

    snaps.forEach((snap, idx) => {
      if (!snap?.exists()) return;
      const p = candidatePaths[idx];
      const isDirectFrame = p.endsWith(`/${fk}`) || p.endsWith(`/${fkLower}`) || p.endsWith(`/${targetDate}_${targetShiftLower}`);
      walkAny(snap.val(), isDirectFrame ? targetDate : "", isDirectFrame ? targetShiftLower : "", isDirectFrame);
    });

    return out;
  }

  async function syncLocks() {
    if (lastLocksRaw) { isLocked = extractDutyLock(lastLocksRaw, activeDate, activeShift); applyLockBadge(); }
    try {
      const code = await getMyCentreCode();
      const snap = await get(ref(rtdb, `centers/${code}/locks`));
      if (destroyed) return;
      lastLocksRaw = snap.exists() ? snap.val() : null;
      isLocked = extractDutyLock(lastLocksRaw, activeDate, activeShift);
      renderAll();
    } catch (_) {}
  }

  async function loadFrameData() {
    const seq = ++loadSeq;
    dateEl.value = activeDate; shiftEl.value = activeShift;
    container.querySelector("#dutyFrameBadge").textContent = `${fmtDate(activeDate)} (${activeShift})`;
    setErr("");

    try {
      const code = await getMyCentreCode();
      if (!staffMaster.length) {
        const fetchedStaff = await loadStaffFallback(code);
        if (destroyed || seq !== loadSeq) return;
        if (fetchedStaff.length) staffMaster = fetchedStaff;
      }

      const [dayData, savedBundle] = await Promise.all([
        loadExamDayStudents(activeDate, activeShift, username),
        loadSavedDutyForFrame(code, activeDate, activeShift)
      ]);
      if (destroyed || seq !== loadSeq) return;

      shiftStrength = (dayData.students || []).length;
      onCounts?.({ students: shiftStrength });
      seatingRecords = await loadSeatingFallback(code, activeDate, activeShift, dayData);
      if (destroyed || seq !== loadSeq) return;

      const savedDuty = savedBundle.dutyMap || {};
      const looseDuty = new Map();
      Object.entries(savedDuty).forEach(([k, v]) => looseDuty.set(looseNameKey(k), v));

      hasSavedDuty = savedBundle.foundRecord || Object.keys(savedDuty).length > 0;

      const knownKeys = new Set(staffMaster.map((s) => normName(s.name)));
      Object.entries(savedDuty).forEach(([k, hit]) => {
        if (!knownKeys.has(k) && hit.displayName) {
          staffMaster.push({ name: hit.displayName, designation: hit.baseDesig || hit.role || "Assistant" });
          knownKeys.add(k);
        }
      });
      staffMaster = sortStaffBySeniority(staffMaster);

      checkedMap = {}; roomMap = {}; roleMap = {};
      staffMaster.forEach((s) => {
        const k = normName(s.name);
        const hit = savedDuty[k] || looseDuty.get(looseNameKey(s.name));
        if (hit) {
          checkedMap[k] = true;
          roomMap[k] = hit.room || "";
          roleMap[k] = hit.role || defaultRole(s.designation, shiftStrength);
        } else {
          checkedMap[k] = false;
          roomMap[k] = "";
          roleMap[k] = defaultRole(s.designation, shiftStrength);
        }
      });

      await syncLocks();
      renderAll();
    } catch (e) {
      if (!destroyed && seq === loadSeq) setErr(e.message || "Load failed.");
    }
  }

  container.querySelector("#dutyLoadBtn").addEventListener("click", () => {
    activeDate = normDateISO(dateEl.value) || activeDate;
    activeShift = normShift(shiftEl.value || activeShift);
    loadFrameData();
  });

  container.querySelector("#dutySyncRoomsBtn").addEventListener("click", async () => {
    const code = await getMyCentreCode();
    const dayData = await loadExamDayStudents(activeDate, activeShift, username);
    seatingRecords = await loadSeatingFallback(code, activeDate, activeShift, dayData);
    const rSnap = await get(ref(rtdb, `centers/${code}/rooms`)).catch(() => null);
    if (rSnap?.exists()) {
      const val = rSnap.val() || {};
      roomsMaster = Object.values(val).filter((r) => r && (r.roomName || r.name)).map((r) => ({
        roomName: String(r.roomName || r.name).trim()
      }));
    }
    renderAll();
    setOk(`Room strength synced (${seatingRecords.length} seats).`);
  });

  container.querySelector("#dutySaveBtn").addEventListener("click", async () => {
    if (isLocked) return setErr("Duty module locked hai. Pehle Unlock Module dabayein.");
    const saveBtn = container.querySelector("#dutySaveBtn");
    const prevText = saveBtn.textContent;
    saveBtn.disabled = true;
    saveBtn.textContent = "Saving...";
    try {
      const code = await getMyCentreCode();
      const fk = makeFrameKey(activeDate, activeShift);
      const assignments = {};
      staffMaster.forEach((s) => {
        const k = normName(s.name);
        if (checkedMap[k]) {
          const safeKey = sanitizeDbKey(s.name);
          assignments[safeKey] = {
            name: s.name,
            room: roomMap[k] || "On Duty",
            role: roleMap[k] || defaultRole(s.designation, shiftStrength),
            baseDesig: s.designation
          };
        }
      });
      await set(ref(rtdb, `centers/${code}/dutyPlans/${fk}`), {
        username: userKey,
        date: activeDate,
        shift: activeShift,
        shiftStrength,
        assignments,
        updatedAt: new Date().toISOString()
      });
      hasSavedDuty = true;
      renderAll();
      setOk(`Duty roster saved (${Object.keys(assignments).length} staff).`);
    } catch (e) {
      setErr(e?.message || "Duty roster save nahi ho paya.");
    } finally {
      saveBtn.textContent = prevText;
      saveBtn.disabled = isLocked;
    }
  });

  container.querySelector("#dutyLockBtn").addEventListener("click", async () => {
    const nextLocked = !isLocked;
    isLocked = nextLocked;
    applyLockBadge();
    await saveFrameModuleLock(activeDate, activeShift, "duty", nextLocked, username);

    if (!nextLocked) {
      try {
        const code = await getMyCentreCode();
        const locksRef = ref(rtdb, `centers/${code}/locks`);
        const snap = await get(locksRef);
        if (snap.exists()) {
          const raw = snap.val() || {};
          const targetDate = normDateISO(activeDate);
          const targetShiftLower = normShift(activeShift).toLowerCase();
          const fkLower = `${targetDate}_${targetShiftLower}`;

          const updates = {};
          Object.entries(raw).forEach(([k, item]) => {
            const kl = String(k).trim().toLowerCase();
            if (kl === fkLower && item && typeof item === "object" && item.duty !== undefined) {
              if (typeof item.duty === "object") {
                updates[`${k}/duty/locked`] = false;
              } else {
                updates[`${k}/duty`] = false;
              }
            }
            if (item && typeof item === "object") {
              const mod = String(item.ModuleKey ?? item.moduleKey ?? "").trim().toLowerCase();
              const dt = normDateISO(item.Date ?? item.date ?? "");
              const sh = String(item.Shift ?? item.shift ?? "").trim().toLowerCase();
              if (mod === "duty" && dt === targetDate && sh === targetShiftLower) {
                if (item.IsLocked !== undefined) updates[`${k}/IsLocked`] = false;
                if (item.isLocked !== undefined) updates[`${k}/isLocked`] = false;
                if (item.locked !== undefined) updates[`${k}/locked`] = false;
              }
            }
          });

          if (Object.keys(updates).length) {
            await update(locksRef, updates);
          }
        }
      } catch (_) {}
    }

    await syncLocks();
  });

  container.querySelector("#dutyChiefSelect").addEventListener("change", (e) => applyCommandChoice("CHIEF", e.target.value));
  container.querySelector("#dutyCentreSelect").addEventListener("change", (e) => applyCommandChoice("CENTRE", e.target.value));
  container.querySelector("#dutyDsSelect").addEventListener("change", (e) => applyCommandChoice("DS", e.target.value));

  placeEl.addEventListener("change", () => {
    const clean = (placeEl.value || "").trim() || "Sampla";
    placeEl.value = clean;
    try { localStorage.setItem(placeKey, clean); } catch (_) {}
    container.querySelector("#dutyPreviewArea").innerHTML = buildEc23Html();
  });

  container.querySelector("#dutyPrintBtn").addEventListener("click", () => {
    const w = window.open("", "_blank");
    w.document.write(`<!DOCTYPE html><html><head><title>Form No. Ec-2(3)</title><style>
      @page{size:A4 portrait;margin:16mm 18mm;}
      body{font-family:Arial,sans-serif;color:#000;margin:0;padding:0;background:#fff;}
      .duty-sheet-top{display:flex;justify-content:space-between;font-size:12px;font-weight:700;}
      .duty-sheet-title{text-align:center;margin:8px 0 3px 0;font-family:"Times New Roman",serif;font-size:22px;font-weight:700;}
      .duty-sheet-sub{text-align:center;font-size:14px;font-weight:700;margin-bottom:14px;}
      .duty-sheet-meta{font-size:15px;line-height:1.85;margin-bottom:16px;}
      .duty-sheet-meta .duty-ul{display:inline-block;border-bottom:1px dashed #000;font-weight:700;text-align:center;padding:0 6px;}
      table{width:100%;border-collapse:collapse;font-size:13px;text-align:center;border:2px solid #000;}
      th,td{border:1.5px solid #000;padding:6px 8px;}
      .duty-sign-row{display:flex;justify-content:space-between;margin-top:88px;padding-top:12px;font-size:15px;font-weight:700;}
    </style></head><body>${buildEc23Html()}<script>setTimeout(()=>window.print(),300)<\/script></body></html>`);
    w.document.close();
  });

  unsubLocks = subscribeCenterSection("locks", (raw) => {
    if (destroyed) return;
    lastLocksRaw = raw;
    isLocked = extractDutyLock(raw, activeDate, activeShift);
    renderAll();
  });

  getMyCentreCode().then((code) => {
    if (destroyed || !code) return;
    unsubStaff = onValue(ref(rtdb, `centers/${code}/staff`), (snap) => {
      if (destroyed) return;
      const parsed = parseStaffListFromRaw(snap.exists() ? snap.val() : null, username);
      if (parsed.length) {
        staffMaster = parsed;
        loadFrameData();
      } else {
        loadStaffFallback(code).then((fb) => {
          if (destroyed || !fb.length) return;
          staffMaster = fb;
          loadFrameData();
        });
      }
    });
    unsubRooms = onValue(ref(rtdb, `centers/${code}/rooms`), (snap) => {
      if (destroyed) return;
      const val = snap.exists() ? snap.val() : {};
      roomsMaster = Object.values(val || {}).filter((r) => r && (r.roomName || r.name)).map((r) => ({
        roomName: String(r.roomName || r.name).trim()
      }));
      renderAll();
    });
  });

  if (window.mduPortal?.onFrameChange) {
    unsubFrame = window.mduPortal.onFrameChange((next) => {
      if (next.view && next.view !== "duty") return;
      activeDate = normDateISO(next.date) || activeDate;
      activeShift = normShift(next.shift || activeShift);
      loadFrameData();
    });
  }

  loadFrameData();

  return () => {
    destroyed = true;
    [unsubStaff, unsubRooms, unsubLocks, unsubFrame].forEach((fn) => fn?.());
  };
}
