import {
  subscribeRoomsMaster,
  subscribeShiftRoomOverrides,
  saveMasterRoom,
  saveShiftRoomOverride,
  resetShiftRoomOverride,
  normalizeRows,
  rowsCapacity
} from "../services/rooms.service.js";
import {
  subscribeCenterSection,
  getMyCentreCode,
  saveCenterRecord
} from "../services/center-db.service.js";
import { ref, set, remove, get } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { rtdb } from "../config/firebase-config.js";
import {
  normalizeDateISO,
  loadExamDayStudents
} from "../services/seating.service.js";
import { frameKey, normShift, saveFrameModuleLock } from "../services/master-control.service.js";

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

function parseAnyDateISO(raw) {
  if (!raw) return "";
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return raw.toISOString().slice(0, 10);
  }
  const s = String(raw).trim().slice(0, 10);
  const dmy = s.match(/^(\d{2})[-\/](\d{2})[-\/](\d{4})$/);
  if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  const iso = normalizeDateISO(raw);
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso : s;
}

function normRoomCompare(r) {
  return String(r ?? "").toLowerCase().replace(/^room\s*(no\.?:?)?\s*/i, "").trim();
}

function formatRoomHeading(rName) {
  const raw = String(rName ?? "").trim();
  if (!raw) return "Room";
  if (/^room\b/i.test(raw)) return raw;
  return `Room No. ${raw}`;
}

function cleanCode(v) {
  return String(v ?? "").replace(/\.0$/, "").trim();
}

function toBool(v) {
  return v === true || v === 1 || String(v ?? "").trim().toLowerCase() === "true";
}

function normalizeRecordsArray(rawRecords) {
  const list = Array.isArray(rawRecords)
    ? rawRecords
    : rawRecords && typeof rawRecords === "object"
      ? Object.values(rawRecords)
      : [];

  return list
    .filter((r) => r && typeof r === "object")
    .map((r) => ({
      roll: cleanCode(r.roll ?? r.RollNumber ?? r.rollNo ?? ""),
      code: cleanCode(r.code ?? r.PaperCode ?? r.paperCode ?? ""),
      course: String(r.course ?? r.Course ?? "").trim(),
      sem: String(r.sem ?? r.semester ?? r.Semester ?? "").trim(),
      subject: String(r.subject ?? r.Subject ?? r["Subject Name"] ?? "").trim(),
      room: String(r.room ?? r.RoomNo ?? r.roomName ?? "").trim(),
      row: Number(r.row ?? r.RowNo ?? 1) || 1,
      bench: Number(r.bench ?? r.BenchNo ?? 1) || 1
    }))
    .filter((r) => r.roll && r.room);
}

function matchesFrameKey(keyStr, targetISO, targetShift) {
  const k = String(keyStr || "").trim().toLowerCase();
  if (!k) return false;
  const dmyDash = fmtDate(targetISO);
  const dmySlash = dmyDash.replace(/-/g, "/");
  const sh = targetShift.toLowerCase();
  const shShort = sh === "morning" ? "m" : "e";
  return new Set([
    frameKey(targetISO, targetShift).toLowerCase(),
    `${targetISO}_${sh}`,
    `${targetISO}-${sh}`,
    `${targetISO}|${sh}`,
    `${targetISO}_${shShort}`,
    `${dmyDash}_${sh}`,
    `${dmyDash}-${sh}`,
    `${dmyDash} (${sh})`,
    `${dmySlash}_${sh}`,
    `${dmySlash} (${sh})`
  ]).has(k);
}

function findPlanInSeatingPlans(raw, targetISO, targetShift) {
  if (!raw || typeof raw !== "object") return null;

  // 1. Direct / case-insensitive frameKey match
  for (const [k, v] of Object.entries(raw)) {
    if (!v || typeof v !== "object") continue;
    if (matchesFrameKey(k, targetISO, targetShift)) {
      const recs = normalizeRecordsArray(v.records ?? v.seatMatrix ?? v);
      if (recs.length) {
        return {
          records: recs,
          roomCopiesMap: v.roomCopiesMap && typeof v.roomCopiesMap === "object" ? v.roomCopiesMap : {}
        };
      }
    }
  }

  // 2. Date + Shift field match inside entries
  for (const [, v] of Object.entries(raw)) {
    if (!v || typeof v !== "object") continue;
    const vDate = parseAnyDateISO(v.date ?? v.Date ?? v.examDate ?? "");
    const vShift = v.shift ?? v.Shift ? normShift(v.shift ?? v.Shift) : "";
    if (vDate === targetISO && (!vShift || vShift === targetShift)) {
      const recs = normalizeRecordsArray(v.records ?? v.seatMatrix ?? v);
      if (recs.length) {
        return {
          records: recs,
          roomCopiesMap: v.roomCopiesMap && typeof v.roomCopiesMap === "object" ? v.roomCopiesMap : {}
        };
      }
    }
  }

  // 3. Nested date -> shift
  for (const [k, v] of Object.entries(raw)) {
    if (!v || typeof v !== "object") continue;
    if (parseAnyDateISO(k) === targetISO) {
      const node = v[targetShift] || v[targetShift.toLowerCase()] || v;
      const recs = normalizeRecordsArray(node?.records ?? node?.seatMatrix ?? node);
      if (recs.length) {
        return {
          records: recs,
          roomCopiesMap: node?.roomCopiesMap && typeof node.roomCopiesMap === "object" ? node.roomCopiesMap : {}
        };
      }
    }
  }

  return null;
}

function extractLegacySeatingRows(raw, targetISO, targetShift, currentUser) {
  if (!raw || typeof raw !== "object") return [];
  const uTarget = String(currentUser || "").trim().toLowerCase();
  const allRows = [];
  const userRows = [];

  const walk = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(walk);
    const hasRowFields = (node.RollNumber ?? node.roll) !== undefined && (node.RoomNo ?? node.room) !== undefined;
    if (hasRowFields) {
      const rDate = parseAnyDateISO(node.Date ?? node.date ?? "");
      const rShift = normShift(node.Shift ?? node.shift ?? "Morning");
      if (rDate === targetISO && rShift === targetShift) {
        const norm = normalizeRecordsArray([node]);
        allRows.push(...norm);
        const rUser = String(node.Username ?? node.username ?? "").trim().toLowerCase();
        if (!uTarget || !rUser || rUser === uTarget) userRows.push(...norm);
      }
      return;
    }
    Object.values(node).forEach(walk);
  };

  walk(raw);
  return userRows.length ? userRows : allRows;
}

function extractLockFlag(raw, targetISO, targetShift, currentUser, cachedLocks) {
  const uTarget = String(currentUser || "").trim().toLowerCase();

  if (raw && typeof raw === "object") {
    const checkNode = (node) => {
      if (!node || typeof node !== "object") return false;
      const val = node.seating ?? node.locked ?? node.isLocked;
      return toBool(val);
    };
    for (const [k, v] of Object.entries(raw)) {
      if (matchesFrameKey(k, targetISO, targetShift) && checkNode(v)) return true;
      if (parseAnyDateISO(k) === targetISO && v && typeof v === "object") {
        const shNode = v[targetShift] || v[targetShift.toLowerCase()];
        if (checkNode(shNode) || checkNode(v)) return true;
      }
    }
  }

  if (Array.isArray(cachedLocks)) {
    const match = cachedLocks.find((r) => {
      const d = parseAnyDateISO(r.Date ?? r.date ?? "");
      const s = normShift(r.Shift ?? r.shift ?? "Morning");
      const mKey = String(r.ModuleKey ?? r.moduleKey ?? "").trim().toLowerCase();
      const u = String(r.Username ?? r.username ?? "").trim().toLowerCase();
      return d === targetISO && s === targetShift && mKey === "seating" && (!uTarget || !u || u === uTarget);
    });
    if (match) return toBool(match.IsLocked ?? match.locked);
  }

  return false;
}

export function mountSeatingStudio(container, { username, frame, onCounts }) {
  let activeDate = parseAnyDateISO(frame?.date) || new Date().toISOString().slice(0, 10);
  let activeShift = normShift(frame?.shift || "Morning");
  let isLocked = false;
  let loadSeq = 0;

  const cacheKey = `mdu_seating_cache_${String(username || "default").toLowerCase()}`;
  let cachedWorkbook = (() => {
    try {
      return JSON.parse(localStorage.getItem(cacheKey) || "null") || { seatingRows: [], locks: [] };
    } catch (_) {
      return { seatingRows: [], locks: [] };
    }
  })();

  let masterRooms = [];
  let shiftOverrides = {};

  let dayStudents = [];
  let studentMetaByRollCode = new Map();
  let studentMetaByCode = new Map();
  let pendingStudents = [];
  let seatingRecords = [];
  let planSourceLabel = "None";

  let latestPlansRaw = null;
  let latestLegacyRowsRaw = null;
  let latestLocksRaw = null;

  let roomCopiesMap = {};
  let roomSingleHtmlMap = {};
  let builtHtml = "";

  let unsubRooms = null;
  let unsubOverrides = null;
  let unsubPlans = null;
  let unsubLegacyPlans = null;
  let unsubLocks = null;
  let unsubFrame = null;
  let destroyed = false;

  container.innerHTML = `
    <style>
      .seat-stack { display: flex; flex-direction: column; gap: 14px; }
      .seat-panel { width: 100%; background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 10px; padding: 14px; }
      .seat-rows-box { display: flex; flex-wrap: wrap; gap: 8px; margin: 8px 0; }
      .seat-room-list { max-height: 310px; overflow: auto; border: 1px solid #e2e8f0; border-radius: 8px; background: #fff; margin-top: 8px; }
      .seat-preview { width: 100%; margin-top: 14px; border: 1.5px solid #0f172a; border-radius: 10px; padding: 16px; background: #fff; color: #000; }
      .seating-page-sheet { border: 1.5px solid #000; padding: 10px; margin-bottom: 12px; page-break-inside: avoid; }
      .seating-page-sheet table { width: 100%; border-collapse: collapse; table-layout: fixed; text-align: center; }
      .seating-page-sheet th, .seating-page-sheet td { border: 1px solid #000; padding: 4px; font-size: 12px; }
      .seating-code-line { display: flex; flex-wrap: wrap; gap: 6px; margin: 4px 0 7px; font-size: 11.5px; line-height: 1.35; }
      .seating-code-item { border: 1px solid #000; padding: 2px 7px; border-radius: 3px; background: #f8fafc; }
    </style>

    <div class="subbox row" style="justify-content:space-between;">
      <div class="row">
        <h3 style="margin:0;">2. Seating Plan Studio (Room Setup + Allocation)</h3>
        <span id="seatFrameBadge" class="badge badge-base">${esc(fmtDate(activeDate))} (${esc(activeShift)})</span>
        <span id="seatLockBadge" class="badge badge-base">Unlocked</span>
        <span id="seatSavedBadge" class="badge badge-base">No Saved Plan</span>
      </div>
      <div class="row">
        <input id="seatDateInput" type="date" value="${esc(activeDate)}" />
        <select id="seatShiftInput">
          <option value="Morning" ${activeShift === "Morning" ? "selected" : ""}>Morning</option>
          <option value="Evening" ${activeShift === "Evening" ? "selected" : ""}>Evening</option>
        </select>
        <button type="button" id="seatLoadBtn" class="secondary">Load Data</button>
        <label class="small">Legacy Excel:
          <input type="file" id="spRestoreFile" accept=".xlsx,.xls" style="max-width:155px;" />
        </label>
        <button type="button" id="seatSaveBtn">Save Seating Plan</button>
        <button type="button" id="seatLockBtn" class="warn">Lock Module</button>
      </div>
    </div>

    <div id="seatErr" class="err"></div>
    <div id="seatOk" class="ok"></div>

    <div class="seat-stack">
      <div class="seat-panel">
        <h4 style="margin:0 0 8px 0;">Rooms &amp; Shift Layout</h4>
        <div class="subbox">
          <div class="row">
            <strong class="small">Override:</strong>
            <select id="stOvRoom" style="flex:1;min-width:200px;"><option value="">Pick Room for Override</option></select>
            <button type="button" id="stResetOvBtn" class="warn">Reset Override</button>
          </div>
        </div>
        <form id="stRoomForm" class="subbox">
          <input id="stRoomId" type="hidden" />
          <div class="row" style="margin-bottom:8px;">
            <input id="stRoomName" placeholder="Room Identifier (e.g. Room No. 26)" required style="flex:1;min-width:180px;" />
            <label class="small fw-bold">Rows:
              <input id="stRowsCount" type="number" min="1" max="12" value="4" style="width:74px;" />
            </label>
            <button type="submit" id="stSaveMasterRoomBtn">Save Master Room</button>
            <button type="button" id="stSaveShiftRoomBtn" class="secondary">Save for Date &amp; Shift</button>
            <button type="button" id="stClearRoomBtn" class="ghost">Clear</button>
          </div>
          <div id="stRowInputs" class="seat-rows-box"></div>
        </form>
        <div id="stRoomsList" class="seat-room-list"></div>
      </div>

      <div class="seat-panel">
        <h4 style="margin:0 0 8px 0;">Seating Plan Generation</h4>
        <div class="row">
          <select id="spRoomSelect" style="flex:1;min-width:220px;"></select>
          <select id="spCopies" style="width:120px;">
            <option value="1">1 Copy</option>
            <option value="2" selected>2 Copies</option>
            <option value="3">3 Copies</option>
            <option value="4">4 Copies</option>
          </select>
          <button type="button" id="spAddRoomBtn" class="secondary">+ Add Room</button>
          <button type="button" id="spClearBtn" class="ghost">Clear Rough Plan</button>
        </div>
        <div id="spRoomMeta" class="small" style="margin-top:8px;color:#475569;"></div>

        <div class="row" style="margin-top:10px;justify-content:space-between;">
          <div class="row">
            <span class="badge badge-base" id="spTotalBadge">Loaded: 0</span>
            <span class="badge badge-ov" id="spRemBadge">Remaining: 0</span>
          </div>
          <div class="row">
            <select id="spOrient">
              <option value="portrait">A4 Portrait</option>
              <option value="landscape">A4 Landscape</option>
            </select>
            <button type="button" id="spPrintBtn">Print / Save PDF</button>
            <button type="button" id="spExcelBtn" class="secondary">Download Excel (.xlsx)</button>
          </div>
        </div>

        <div id="spCopiesList" class="row" style="margin-top:10px;"></div>
      </div>
    </div>

    <div class="seat-preview">
      <div class="row" style="justify-content:space-between;margin-bottom:8px;">
        <strong>Seating Plan Print Preview</strong>
        <span class="small" id="spSummaryText">0 rooms allocated</span>
      </div>
      <div id="spPreviewArea"></div>
    </div>
  `;

  const setErr = (m) => { container.querySelector("#seatErr").textContent = m || ""; if (m) container.querySelector("#seatOk").textContent = ""; };
  const setOk = (m) => { container.querySelector("#seatOk").textContent = m || ""; if (m) container.querySelector("#seatErr").textContent = ""; };

  const seatDateInput = container.querySelector("#seatDateInput");
  const seatShiftInput = container.querySelector("#seatShiftInput");
  const seatLoadBtn = container.querySelector("#seatLoadBtn");
  const ovRoomEl = container.querySelector("#stOvRoom");
  const rowsCountEl = container.querySelector("#stRowsCount");
  const rowInputsEl = container.querySelector("#stRowInputs");

  function renderRowInputs(existing = [8, 8, 7, 7]) {
    const count = Math.max(1, Math.min(12, Number(rowsCountEl.value) || existing.length || 4));
    rowsCountEl.value = count;
    rowInputsEl.innerHTML = Array.from({ length: count }, (_, i) => {
      const val = existing[i] !== undefined ? existing[i] : 7;
      return `<label class="small fw-bold">R${i + 1}: <input type="number" min="0" class="st-row-cap" value="${esc(val)}" style="width:68px;" /></label>`;
    }).join("");
  }

  function readRowInputs() {
    return Array.from(rowInputsEl.querySelectorAll(".st-row-cap")).map((el) => Math.max(0, Number(el.value) || 0));
  }

  function getEffectiveRooms() {
    return masterRooms.map((b) => {
      const ov = shiftOverrides[b.id];
      const rows = ov ? normalizeRows(ov.Row ?? ov.rows ?? b.rows) : b.rows;
      const capacity = ov ? Number(ov.Capacity ?? ov.capacity ?? rowsCapacity(rows)) : b.capacity;
      return { id: b.id, roomName: b.roomName, baseCapacity: b.capacity, baseRows: b.rows, capacity, rows, isOverride: Boolean(ov) };
    });
  }

  function findRoomConfig(rName) {
    const eff = getEffectiveRooms();
    return eff.find((r) => r.roomName === rName) || eff.find((r) => normRoomCompare(r.roomName) === normRoomCompare(rName)) || null;
  }

  function fillRoomForm(roomId) {
    const base = masterRooms.find((r) => r.id === roomId);
    if (!base) return;
    const ov = shiftOverrides[roomId];
    const rows = ov ? normalizeRows(ov.Row ?? ov.rows ?? base.rows) : base.rows;
    container.querySelector("#stRoomId").value = base.id;
    container.querySelector("#stRoomName").value = base.roomName;
    rowsCountEl.value = rows.length || 4;
    renderRowInputs(rows);
    ovRoomEl.value = base.id;
  }

  function renderRooms() {
    onCounts?.({ rooms: masterRooms.length });
    const effRooms = getEffectiveRooms();
    const curPick = ovRoomEl.value;
    ovRoomEl.innerHTML = `<option value="">Pick Room for Override</option>` +
      masterRooms.map((r) => `<option value="${esc(r.id)}">${esc(r.roomName)}</option>`).join("");
    if (masterRooms.some((r) => r.id === curPick)) ovRoomEl.value = curPick;

    const listEl = container.querySelector("#stRoomsList");
    if (!effRooms.length) {
      listEl.innerHTML = `<div class="small" style="padding:10px;color:#64748b;">No rooms configured.</div>`;
    } else {
      listEl.innerHTML = `<table><thead><tr><th>Room</th><th>Cap</th><th>Rows</th><th>Status</th><th>Actions</th></tr></thead><tbody>${
        effRooms.map((r, i) => `
          <tr>
            <td><b>${esc(r.roomName)}</b></td><td><b>${esc(r.capacity)}</b></td><td>${esc(JSON.stringify(r.rows))}</td>
            <td>${r.isOverride ? '<span class="badge badge-ov">Override</span>' : '<span class="badge badge-base">Master</span>'}</td>
            <td>
              <button type="button" class="ghost" data-move="${i}" data-dir="-1">▲</button>
              <button type="button" class="ghost" data-move="${i}" data-dir="1">▼</button>
              <button type="button" class="ghost" data-edit-room="${esc(r.id)}">Edit</button>
              <button type="button" class="ghost" data-del-room="${esc(r.id)}">Del</button>
            </td>
          </tr>
        `).join("")
      }</tbody></table>`;

      listEl.querySelectorAll("[data-edit-room]").forEach((btn) => btn.addEventListener("click", () => fillRoomForm(btn.dataset.editRoom)));
      listEl.querySelectorAll("[data-del-room]").forEach((btn) => btn.addEventListener("click", async () => {
        if (isLocked) return setErr("Module locked hai.");
        if (!confirm("Delete room?")) return;
        const code = await getMyCentreCode();
        await remove(ref(rtdb, `centers/${code}/rooms/${btn.dataset.delRoom}`));
        setOk("Room deleted.");
      }));
      listEl.querySelectorAll("[data-move]").forEach((btn) => btn.addEventListener("click", async () => {
        if (isLocked) return setErr("Module locked hai.");
        const idx = Number(btn.dataset.move), target = idx + Number(btn.dataset.dir);
        if (target < 0 || target >= masterRooms.length) return;
        const copy = masterRooms.slice();
        [copy[idx], copy[target]] = [copy[target], copy[idx]];
        for (let k = 0; k < copy.length; k++) {
          const r = copy[k];
          await saveCenterRecord("rooms", r.id, { Username: username, "Room Name": r.roomName, Capacity: r.capacity, Row: JSON.stringify(r.rows), Order: k + 1 });
        }
        setOk("Room order updated.");
      }));
    }

    const sel = container.querySelector("#spRoomSelect");
    const prev = sel.value;
    sel.innerHTML = effRooms.length
      ? effRooms.map((r) => `<option value="${esc(r.roomName)}">${esc(r.roomName)} (${esc(r.capacity)} seats)</option>`).join("")
      : `<option value="">Add Room Above First</option>`;
    if (prev && effRooms.some((r) => r.roomName === prev)) sel.value = prev;
    updateRoomMeta();
  }

  function updateRoomMeta() {
    const rName = container.querySelector("#spRoomSelect").value;
    const room = findRoomConfig(rName);
    container.querySelector("#spRoomMeta").textContent = room
      ? `Selected: ${formatRoomHeading(room.roomName)} | Capacity: ${room.capacity} | Rows: [${(room.rows || []).join(", ")}]`
      : "";
  }

  function enrichRecordsWithStudentMeta(records) {
    return (records || []).map((rec) => {
      const mExact = studentMetaByRollCode.get(`${rec.roll}_${rec.code}`);
      const mCode = studentMetaByCode.get(rec.code);
      const m = mExact || mCode || {};
      return {
        ...rec,
        course: rec.course || m.course || "",
        sem: rec.sem || m.sem || "",
        subject: rec.subject || m.subject || ""
      };
    });
  }

  function rebuildPending() {
    const seated = new Set(seatingRecords.map((r) => `${r.roll}_${r.code || ""}`));
    pendingStudents = dayStudents.filter((s) => !seated.has(`${s.roll}_${s.code || ""}`));
    container.querySelector("#spTotalBadge").textContent = `Loaded: ${dayStudents.length}`;
    container.querySelector("#spRemBadge").textContent = `Remaining: ${pendingStudents.length}`;
  }

  function buildRoomSheetHtml(rName, rowsList) {
    const prof = window.mduPortal?.getProfile() || {};
    const college = prof.collegeName || "GOVT. COLLEGE SAMPLA";
    const centre = prof.centreCode || "819";
    const enrichedRows = enrichRecordsWithStudentMeta(rowsList);

    const roomObj = findRoomConfig(rName);
    const maxRowFromData = Math.max(...enrichedRows.map((x) => Number(x.row) || 1), 1);
    const rowCaps = roomObj?.rows?.length
      ? roomObj.rows.slice(0, Math.max(roomObj.rows.length, maxRowFromData))
      : Array.from({ length: maxRowFromData }, () => 7);
    const maxBenches = Math.max(...rowCaps, ...enrichedRows.map((x) => Number(x.bench) || 1), 1);

    const codeGroups = new Map();
    enrichedRows.forEach((st) => {
      const code = st.code || "N/A";
      const prev = codeGroups.get(code) || {
        code,
        course: st.course || "",
        sem: st.sem || "",
        subject: st.subject || "",
        count: 0
      };
      if (!prev.course && st.course) prev.course = st.course;
      if (!prev.sem && st.sem) prev.sem = st.sem;
      if (!prev.subject && st.subject) prev.subject = st.subject;
      prev.count += 1;
      codeGroups.set(code, prev);
    });

    const codeLineHtml = [...codeGroups.values()].map((g) => {
      const parts = [];
      if (g.course) parts.push(g.course);
      if (g.sem) parts.push(`Sem ${g.sem}`);
      if (g.subject) parts.push(g.subject);
      parts.push(`${g.code} (${g.count})`);
      return `<span class="seating-code-item">${esc(parts.join(" | "))}</span>`;
    }).join(" ");

    const matrix = {};
    enrichedRows.forEach((st) => {
      const rIdx = (Number(st.row) || 1) - 1;
      const bIdx = (Number(st.bench) || 1) - 1;
      if (!matrix[rIdx]) matrix[rIdx] = {};
      matrix[rIdx][bIdx] = st;
    });

    const body = Array.from({ length: maxBenches }, (_, b) => `
      <tr>${rowCaps.map((_, r) => {
        const st = matrix[r]?.[b];
        return `<td>${st ? `<b>${esc(st.roll)}</b> <small>(${esc(st.code || "")})</small>` : "-"}</td>`;
      }).join("")}</tr>
    `).join("");

    return `
      <div class="seating-page-sheet">
        <div class="row" style="justify-content:space-between;border-bottom:1px solid #000;padding-bottom:4px;margin-bottom:4px;">
          <b>${esc(formatRoomHeading(rName))} | Strength: ${enrichedRows.length}</b>
          <b>${esc(college)} (${esc(centre)})</b>
          <b>${esc(fmtDate(activeDate))} | ${esc(activeShift)}</b>
        </div>
        <div class="seating-code-line">${codeLineHtml}</div>
        <table>
          <thead><tr>${rowCaps.map((_, i) => `<th>Row ${i + 1}</th>`).join("")}</tr></thead>
          <tbody>${body}</tbody>
        </table>
      </div>
    `;
  }

  function renderPlanPreview() {
    const byRoom = {};
    seatingRecords.forEach((rec) => {
      if (!byRoom[rec.room]) byRoom[rec.room] = [];
      byRoom[rec.room].push(rec);
    });
    const defCopies = Number(container.querySelector("#spCopies").value) || 2;
    roomSingleHtmlMap = {};
    Object.entries(byRoom).forEach(([rName, recs]) => {
      roomSingleHtmlMap[rName] = buildRoomSheetHtml(rName, recs);
      if (!roomCopiesMap[rName]) roomCopiesMap[rName] = defCopies;
    });

    builtHtml = Object.values(roomSingleHtmlMap).join("");
    container.querySelector("#spPreviewArea").innerHTML = builtHtml || `<p style="color:#64748b;">Koi room seating plan mein add nahi hai.</p>`;
    container.querySelector("#spSummaryText").textContent =
      `${Object.keys(roomSingleHtmlMap).length} rooms allocated (${seatingRecords.length} seats) • Source: ${planSourceLabel}`;

    const savedBadge = container.querySelector("#seatSavedBadge");
    if (seatingRecords.length > 0) {
      savedBadge.className = "badge badge-base";
      savedBadge.textContent = isLocked ? `Saved & Locked (${seatingRecords.length})` : `Saved (${seatingRecords.length})`;
    } else {
      savedBadge.className = "badge badge-ov";
      savedBadge.textContent = "No Saved Plan";
    }

    container.querySelector("#spCopiesList").innerHTML = Object.keys(roomSingleHtmlMap).map((rName) => `
      <span class="badge badge-base">
        ${esc(formatRoomHeading(rName))} (${byRoom[rName].length})
        <select class="sp-copy-sel" data-room="${esc(rName)}" style="padding:2px 4px;font-size:11px;margin-left:4px;">
          ${[1, 2, 3, 4].map((n) => `<option value="${n}" ${(roomCopiesMap[rName] || 2) === n ? "selected" : ""}>${n}x</option>`).join("")}
        </select>
      </span>
    `).join("");

    container.querySelectorAll(".sp-copy-sel").forEach((sel) =>
      sel.addEventListener("change", () => { roomCopiesMap[sel.dataset.room] = Number(sel.value) || 1; })
    );
  }

  function applySavedPlansFromSources() {
    const planEntry = findPlanInSeatingPlans(latestPlansRaw, activeDate, activeShift);
    if (planEntry && Array.isArray(planEntry.records) && planEntry.records.length > 0) {
      seatingRecords = enrichRecordsWithStudentMeta(planEntry.records);
      roomCopiesMap = { ...planEntry.roomCopiesMap };
      planSourceLabel = "RTDB seatingPlans";
    } else {
      const legacy = extractLegacySeatingRows(latestLegacyRowsRaw, activeDate, activeShift, username);
      if (legacy.length > 0) {
        seatingRecords = enrichRecordsWithStudentMeta(legacy);
        roomCopiesMap = {};
        planSourceLabel = "RTDB Seating_State_Store";
      } else {
        const uTarget = String(username || "").trim().toLowerCase();
        const cachedRows = (cachedWorkbook.seatingRows || []).filter((r) => {
          const d = parseAnyDateISO(r.Date ?? r.date ?? "");
          const s = normShift(r.Shift ?? r.shift ?? "Morning");
          const u = String(r.Username ?? r.username ?? "").trim().toLowerCase();
          return d === activeDate && s === activeShift && (!uTarget || !u || u === uTarget);
        });
        const normCached = normalizeRecordsArray(cachedRows);
        if (normCached.length > 0) {
          seatingRecords = enrichRecordsWithStudentMeta(normCached);
          roomCopiesMap = {};
          planSourceLabel = "Excel Fallback";
        } else {
          seatingRecords = [];
          roomCopiesMap = {};
          planSourceLabel = "None";
        }
      }
    }
    rebuildPending();
    renderPlanPreview();
  }

  function applyLock() {
    const badge = container.querySelector("#seatLockBadge");
    badge.className = isLocked ? "badge badge-ov" : "badge badge-base";
    badge.textContent = isLocked ? "Locked" : "Unlocked";
    container.querySelector("#seatLockBtn").textContent = isLocked ? "Unlock Module" : "Lock Module";
    container.querySelector("#seatSaveBtn").disabled = isLocked;
    container.querySelector("#spAddRoomBtn").disabled = isLocked;
    container.querySelector("#spClearBtn").disabled = isLocked;
    container.querySelector("#stSaveMasterRoomBtn").disabled = isLocked;
    container.querySelector("#stSaveShiftRoomBtn").disabled = isLocked;
    container.querySelector("#stResetOvBtn").disabled = isLocked;
    renderPlanPreview();
  }

  async function fetchDirectFromDatabase() {
    try {
      const centreCode = await getMyCentreCode();
      const [plansSnap, legacySnap, locksSnap, studentsSnap] = await Promise.all([
        get(ref(rtdb, `centers/${centreCode}/seatingPlans`)).catch(() => null),
        get(ref(rtdb, `centers/${centreCode}/Seating_State_Store`)).catch(() => null),
        get(ref(rtdb, `centers/${centreCode}/locks`)).catch(() => null),
        get(ref(rtdb, `centers/${centreCode}/students`)).catch(() => null)
      ]);
      if (plansSnap?.exists()) latestPlansRaw = plansSnap.val();
      if (legacySnap?.exists()) latestLegacyRowsRaw = legacySnap.val();
      if (locksSnap?.exists()) latestLocksRaw = locksSnap.val();
      if (studentsSnap?.exists()) {
        const mapRC = new Map();
        const mapC = new Map();
        Object.values(studentsSnap.val() || {}).forEach((st) => {
          if (!st || typeof st !== "object") return;
          const roll = cleanCode(st.roll ?? st["Roll No"] ?? st.RollNo ?? "");
          const code = cleanCode(st.code ?? st.paperCode ?? st["Paper Code"] ?? "");
          const meta = {
            course: String(st.course ?? st.Course ?? "").trim(),
            sem: String(st.sem ?? st.semester ?? st.Semester ?? "").trim(),
            subject: String(st.subject ?? st["Subject Name"] ?? "").trim()
          };
          if (roll && code) mapRC.set(`${roll}_${code}`, meta);
          if (code && !mapC.has(code)) mapC.set(code, meta);
        });
        studentMetaByRollCode = mapRC;
        studentMetaByCode = mapC;
      }
    } catch (_) {}
  }

  async function bindFrame({ forceFetch = false } = {}) {
    const mySeq = ++loadSeq;
    seatDateInput.value = activeDate;
    seatShiftInput.value = activeShift;
    container.querySelector("#seatFrameBadge").textContent = `${fmtDate(activeDate)} (${activeShift})`;

    if (forceFetch) {
      seatLoadBtn.disabled = true;
      seatLoadBtn.textContent = "Loading...";
    }

    try {
      if (forceFetch) await fetchDirectFromDatabase();
      if (destroyed || mySeq !== loadSeq) return;

      isLocked = extractLockFlag(latestLocksRaw, activeDate, activeShift, username, cachedWorkbook.locks);
      applyLock();
      applySavedPlansFromSources();

      const dayRes = await loadExamDayStudents(activeDate, activeShift);
      if (destroyed || mySeq !== loadSeq) return;
      dayStudents = Array.isArray(dayRes?.students) ? dayRes.students : [];
      dayStudents.forEach((st) => {
        const roll = cleanCode(st.roll);
        const code = cleanCode(st.code);
        const meta = {
          course: String(st.course || "").trim(),
          sem: String(st.sem || "").trim(),
          subject: String(st.subject || "").trim()
        };
        if (roll && code && !studentMetaByRollCode.has(`${roll}_${code}`)) {
          studentMetaByRollCode.set(`${roll}_${code}`, meta);
        }
        if (code && !studentMetaByCode.has(code)) {
          studentMetaByCode.set(code, meta);
        }
      });
      onCounts?.({ students: dayStudents.length });
      rebuildPending();
      renderPlanPreview();
    } finally {
      if (forceFetch && !destroyed && mySeq === loadSeq) {
        seatLoadBtn.disabled = false;
        seatLoadBtn.textContent = "Load Data";
      }
    }

    unsubOverrides?.();
    unsubOverrides = subscribeShiftRoomOverrides(activeDate, activeShift, (d) => {
      if (destroyed || mySeq !== loadSeq) return;
      shiftOverrides = d || {};
      renderRooms();
      renderPlanPreview();
    });
  }

  seatLoadBtn.addEventListener("click", () => {
    activeDate = parseAnyDateISO(seatDateInput.value) || activeDate;
    activeShift = normShift(seatShiftInput.value || activeShift);
    bindFrame({ forceFetch: true });
  });

  container.querySelector("#spRestoreFile").addEventListener("change", (ev) => {
    const file = ev.target.files?.[0];
    if (!file || typeof window.XLSX === "undefined") return;
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const wb = window.XLSX.read(new Uint8Array(e.target.result), { type: "array" });
        const seatingRows = wb.Sheets?.Seating_State_Store
          ? window.XLSX.utils.sheet_to_json(wb.Sheets.Seating_State_Store, { defval: "" })
          : [];
        const locks = wb.Sheets?.Locks_Master
          ? window.XLSX.utils.sheet_to_json(wb.Sheets.Locks_Master, { defval: "" })
          : [];
        cachedWorkbook = { seatingRows, locks };
        try { localStorage.setItem(cacheKey, JSON.stringify(cachedWorkbook)); } catch (_) {}
        bindFrame({ forceFetch: false });
        setOk(`Excel se ${seatingRows.length} seating rows aur ${locks.length} locks load ho gaye.`);
      } catch (err) { setErr(err.message || "Excel load failed."); }
    };
    reader.readAsArrayBuffer(file);
  });

  rowsCountEl.addEventListener("change", () => renderRowInputs(readRowInputs()));
  ovRoomEl.addEventListener("change", () => ovRoomEl.value && fillRoomForm(ovRoomEl.value));
  container.querySelector("#stClearRoomBtn").addEventListener("click", () => {
    container.querySelector("#stRoomForm").reset();
    container.querySelector("#stRoomId").value = "";
    renderRowInputs([8, 8, 7, 7]);
  });

  container.querySelector("#stRoomForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (isLocked) return setErr("Module locked hai.");
    const rows = readRowInputs();
    try {
      await saveMasterRoom({ id: container.querySelector("#stRoomId").value, roomName: container.querySelector("#stRoomName").value, capacity: rowsCapacity(rows), rows, username });
      setOk("Master room saved.");
    } catch (err) { setErr(err.message); }
  });

  container.querySelector("#stSaveShiftRoomBtn").addEventListener("click", async () => {
    if (isLocked) return setErr("Module locked hai.");
    const rows = readRowInputs();
    try {
      const roomId = container.querySelector("#stRoomId").value || ovRoomEl.value;
      if (!roomId) throw new Error("Select a room first.");
      await saveShiftRoomOverride({ date: activeDate, shift: activeShift, roomId, capacity: rowsCapacity(rows), rows, username });
      setOk(`Override saved for ${activeDate} (${activeShift}).`);
    } catch (err) { setErr(err.message); }
  });

  container.querySelector("#stResetOvBtn").addEventListener("click", async () => {
    if (isLocked) return setErr("Module locked hai.");
    try {
      const id = container.querySelector("#stRoomId").value || ovRoomEl.value;
      if (!id) throw new Error("Select a room first.");
      await resetShiftRoomOverride(activeDate, activeShift, id);
      fillRoomForm(id);
      setOk("Shift override reset.");
    } catch (err) { setErr(err.message); }
  });

  container.querySelector("#spRoomSelect").addEventListener("change", updateRoomMeta);

  container.querySelector("#spAddRoomBtn").addEventListener("click", () => {
    if (isLocked) return setErr("Module locked hai.");
    const rName = container.querySelector("#spRoomSelect").value;
    const room = findRoomConfig(rName);
    if (!room) return setErr("Room select karein.");
    if (seatingRecords.some((x) => normRoomCompare(x.room) === normRoomCompare(rName))) return setErr(`${formatRoomHeading(rName)} already added hai.`);
    if (!pendingStudents.length) return setErr("Remaining students 0 hain.");

    const caps = room.rows?.length ? room.rows : [7, 7, 7, 7];
    const totalCap = caps.reduce((a, b) => a + b, 0);
    const slice = pendingStudents.splice(0, totalCap);
    let idx = 0;
    caps.forEach((cap, rIdx) => {
      for (let bIdx = 0; bIdx < cap && idx < slice.length; bIdx++, idx++) {
        const st = slice[idx];
        seatingRecords.push({
          roll: st.roll, code: st.code, course: st.course || "", sem: st.sem || "", subject: st.subject || "",
          room: room.roomName, row: rIdx + 1, bench: bIdx + 1
        });
      }
    });
    roomCopiesMap[room.roomName] = Number(container.querySelector("#spCopies").value) || 2;
    planSourceLabel = "Draft";
    rebuildPending();
    renderPlanPreview();
    setOk(`${formatRoomHeading(room.roomName)} added (${slice.length} seats).`);
  });

  container.querySelector("#spClearBtn").addEventListener("click", () => {
    if (isLocked) return setErr("Module locked hai.");
    seatingRecords = [];
    roomCopiesMap = {};
    planSourceLabel = "Cleared";
    rebuildPending();
    renderPlanPreview();
    setOk("Rough seating plan cleared.");
  });

  container.querySelector("#seatSaveBtn").addEventListener("click", async () => {
    if (isLocked) return setErr("Module locked hai.");
    const centreCode = await getMyCentreCode();
    const fk = frameKey(activeDate, activeShift);
    await set(ref(rtdb, `centers/${centreCode}/seatingPlans/${fk}`), {
      date: activeDate, shift: activeShift, username,
      records: seatingRecords, roomCopiesMap, updatedAt: new Date().toISOString()
    });
    planSourceLabel = "RTDB seatingPlans";
    renderPlanPreview();
    setOk(`Seating plan saved (${seatingRecords.length} seats).`);
  });

  container.querySelector("#seatLockBtn").addEventListener("click", async () => {
    await saveFrameModuleLock(activeDate, activeShift, "seating", !isLocked, username);
  });

  container.querySelector("#spPrintBtn").addEventListener("click", () => {
    const orient = container.querySelector("#spOrient").value;
    const pages = [];
    Object.entries(roomSingleHtmlMap).forEach(([rName, html]) => {
      const c = Number(roomCopiesMap[rName]) || 1;
      for (let i = 0; i < c; i++) pages.push(html);
    });
    const w = window.open("", "_blank");
    w.document.write(`<!DOCTYPE html><html><head><title>Seating Plan</title><style>@page{size:A4 ${orient};margin:6mm;}body{font-family:Arial,sans-serif;color:#000;}.seating-page-sheet{border:1.5px solid #000;padding:8px;margin-bottom:8px;page-break-inside:avoid;}.seating-code-line{display:flex;flex-wrap:wrap;gap:6px;margin:4px 0 6px;font-size:11px;line-height:1.3;}.seating-code-item{border:1px solid #000;padding:1px 6px;border-radius:3px;}table{width:100%;border-collapse:collapse;table-layout:fixed;text-align:center;}th,td{border:1px solid #000;padding:3px;font-size:11px;}</style></head><body>${pages.join("") || builtHtml}<script>setTimeout(()=>window.print(),300)<\/script></body></html>`);
    w.document.close();
  });

  container.querySelector("#spExcelBtn").addEventListener("click", () => {
    if (typeof window.XLSX === "undefined" || !seatingRecords.length) return;
    const enriched = enrichRecordsWithStudentMeta(seatingRecords);
    const aoa = [["Room", "Row", "Bench", "Roll No", "Paper Code", "Course", "Sem", "Subject"],
      ...enriched.map((r) => [r.room, r.row, r.bench, r.roll, r.code, r.course, r.sem, r.subject])];
    const wb = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(aoa), "Seating_Plan");
    window.XLSX.writeFile(wb, `Seating_${activeDate}_${activeShift}.xlsx`);
  });

  renderRowInputs([8, 8, 7, 7]);
  unsubRooms = subscribeRoomsMaster((list) => {
    if (destroyed) return;
    masterRooms = list || [];
    renderRooms();
    renderPlanPreview();
  });

  unsubPlans = subscribeCenterSection("seatingPlans", (raw) => {
    if (destroyed) return;
    latestPlansRaw = raw || null;
    applySavedPlansFromSources();
  });

  unsubLegacyPlans = subscribeCenterSection("Seating_State_Store", (raw) => {
    if (destroyed) return;
    latestLegacyRowsRaw = raw || null;
    applySavedPlansFromSources();
  });

  unsubLocks = subscribeCenterSection("locks", (raw) => {
    if (destroyed) return;
    latestLocksRaw = raw || null;
    isLocked = extractLockFlag(latestLocksRaw, activeDate, activeShift, username, cachedWorkbook.locks);
    applyLock();
  });

  if (window.mduPortal?.onFrameChange) {
    unsubFrame = window.mduPortal.onFrameChange((next) => {
      if (next.view && next.view !== "seating") return;
      activeDate = parseAnyDateISO(next.date) || activeDate;
      activeShift = normShift(next.shift || activeShift);
      bindFrame({ forceFetch: true });
    });
  }

  bindFrame({ forceFetch: true });

  return () => {
    destroyed = true;
    unsubRooms?.();
    unsubOverrides?.();
    unsubPlans?.();
    unsubLegacyPlans?.();
    unsubLocks?.();
    unsubFrame?.();
  };
}
