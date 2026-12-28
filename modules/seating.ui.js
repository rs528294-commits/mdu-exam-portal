import { ref, get, remove, update } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { rtdb } from "../config/firebase-config.js";
import {
  subscribeRoomsMaster,
  subscribeShiftRoomOverrides,
  saveMasterRoom,
  reorderMasterRooms,
  deleteMasterRoom,
  saveShiftRoomOverride,
  resetShiftRoomOverride,
  normalizeRows,
  rowsCapacity
} from "../services/rooms.service.js";
import {
  subscribeCenterSection,
  getMyCentreCode,
  normDateISO,
  normShift,
  cleanCode,
  isTruthy,
  makeFrameKey
} from "../services/center-db.service.js";
import {
  loadExamDayStudents,
  loadSavedSeatingState,
  saveSeatingPlanToRTDB
} from "../services/seating.service.js";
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

function roomNum(name) {
  const m = String(name || "").match(/(\d+)/);
  return m ? parseInt(m[1], 10) : 999999;
}

function normRoomKey(r) {
  return String(r ?? "").toLowerCase().replace(/^room\s*(no\.?:?)?\s*/i, "").trim();
}

function formatRoomTitle(rName) {
  const raw = String(rName ?? "").trim();
  if (!raw) return "Room No: -";
  return /^room\b/i.test(raw) ? raw : `Room No: ${raw}`;
}

function sanitizeDbKey(key) {
  return String(key ?? "")
    .trim()
    .replace(/[.#$\[\]]/g, "_")
    .replace(/\s+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "") || "room";
}

function getRoomCopies(map, rName, fallback = 2) {
  if (!map || typeof map !== "object") return fallback;
  return Number(map[rName] ?? map[sanitizeDbKey(rName)] ?? fallback) || fallback;
}

function seatPairKey(roll, code) {
  return `${String(roll ?? "").trim()}_${cleanCode(code)}`;
}

function extractSeatingLock(raw, dateStr, shiftStr) {
  if (!raw || typeof raw !== "object") return false;
  const targetDate = normDateISO(dateStr);
  const targetShift = normShift(shiftStr).toLowerCase();
  const fk = `${targetDate}_${targetShift}`;

  const entry = Object.entries(raw).find(
    ([k]) => String(k).trim().toLowerCase() === fk
  )?.[1];

  let frameLocked = null;
  if (entry && typeof entry === "object") {
    if (entry.seating && typeof entry.seating === "object") {
      frameLocked = entry.seating.locked === true || isTruthy(entry.seating.locked);
    } else if (entry.seating !== undefined) {
      frameLocked = entry.seating === true || isTruthy(entry.seating);
    } else if (entry.locked !== undefined) {
      frameLocked = entry.locked === true || isTruthy(entry.locked);
    }
  }

  const legacyLocked = Object.values(raw).some((item) => {
    if (!item || typeof item !== "object") return false;
    const mod = String(item.ModuleKey ?? item.moduleKey ?? "").trim().toLowerCase();
    const dt = normDateISO(item.Date ?? item.date ?? "");
    const sh = String(item.Shift ?? item.shift ?? "").trim().toLowerCase();
    const flag = item.IsLocked ?? item.isLocked ?? item.locked;
    return mod === "seating" && dt === targetDate && sh === targetShift && (flag === true || isTruthy(flag));
  });

  if (frameLocked === true || legacyLocked) return true;
  if (frameLocked === false) return false;
  return false;
}

export function mountSeatingStudio(container, { username, frame, onCounts }) {
  let activeDate = normDateISO(frame?.date) || new Date().toISOString().slice(0, 10);
  let activeShift = normShift(frame?.shift || "Morning");
  let isLocked = false;
  let lastLocksRaw = null;
  let loadSeq = 0;

  let masterRooms = [];
  let shiftOverrides = {};

  let dayStudents = [];
  let studentLookup = { byRollCode: new Map(), byCode: new Map() };
  let pendingStudents = [];
  let seatingRecords = [];
  let planSource = "None";

  let customCodeOrder = [];
  let customOrderActive = false;
  let customOrderFrameKey = "";

  let roomCopiesMap = {};
  let roomSingleHtmlMap = {};
  let builtHtml = "";

  let unsubRooms = null;
  let unsubOverrides = null;
  let unsubLocks = null;
  let unsubFrame = null;
  let destroyed = false;

  container.innerHTML = `
    <style>
      .seat-stack { display: flex; flex-direction: column; gap: 14px; }
      .seat-panel { width: 100%; background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 10px; padding: 14px; }
      .seat-rows-box { display: flex; flex-wrap: wrap; gap: 8px; margin: 8px 0; }
      .seat-room-list { max-height: 300px; overflow: auto; border: 1px solid #e2e8f0; border-radius: 8px; background: #fff; margin-top: 8px; }
      .seat-preview { width: 100%; margin-top: 14px; border: 1.5px solid #0f172a; border-radius: 10px; padding: 14px; background: #fff; color: #000; }
      .seating-page-sheet { font-family: Cambria, Georgia, "Times New Roman", serif; padding: 5px 7px; background: #fff; border: 1px solid #000; border-radius: 4px; page-break-inside: avoid; break-inside: avoid; }
      .seating-sheet-hdr { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; border-bottom: 1.5px solid #000; padding-bottom: 3px; margin-bottom: 4px; font-weight: 700; font-size: 14px; }
      .seating-hdr-left { font-size: 14px; font-weight: 700; white-space: nowrap; }
      .seating-hdr-center { font-size: 14px; font-weight: 700; text-align: center; flex: 1; white-space: normal; word-break: break-word; }
      .seating-hdr-right { font-size: 14px; font-weight: 700; white-space: nowrap; text-align: right; }
      .seating-code-line { display: flex; flex-direction: column; gap: 1px; font-size: 10px; line-height: 1.2; margin-bottom: 4px; }
      .seating-code-row { white-space: normal; word-break: break-word; overflow-wrap: anywhere; }
      .seating-cols-grid { display: grid; gap: 6px; align-items: start; }
      .seating-col-hdr { font-size: 11px; font-weight: 700; border-bottom: 1px solid #000; padding-bottom: 1px; margin-bottom: 2px; text-align: center; }
      .seating-col-item { font-family: Cambria, Georgia, "Times New Roman", serif; line-height: 1.2; text-align: center; white-space: normal; word-break: break-word; }
      .seating-col-item b { font-size: 15px; font-weight: 700; letter-spacing: 0.1px; }
      .seating-col-item small { font-size: 13px; font-weight: 400; }
      .seating-cut-divider { position: relative; border-top: 1.5px dashed #000; margin: 7px 0; text-align: center; }
      .seating-cut-divider span { position: relative; top: -10px; background: #fff; padding: 0 6px; font-size: 12px; }
      .code-order-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 8px; margin-top: 8px; }
      .code-order-card { border: 1px solid #cbd5e1; border-radius: 7px; padding: 8px 10px; background: #fff; display: flex; justify-content: space-between; align-items: center; gap: 8px; }
    </style>

    <div class="subbox row" style="justify-content:space-between;">
      <div class="row">
        <h3 style="margin:0;">2. Seating Plan Studio</h3>
        <span id="seatFrameBadge" class="badge badge-base">${esc(fmtDate(activeDate))} (${esc(activeShift)})</span>
        <span id="seatLockBadge" class="badge badge-base">Unlocked</span>
        <span id="seatSavedBadge" class="badge badge-base">No Plan</span>
      </div>
      <div class="row">
        <input id="seatDateInput" type="date" value="${esc(activeDate)}" />
        <select id="seatShiftInput">
          <option value="Morning" ${activeShift === "Morning" ? "selected" : ""}>Morning</option>
          <option value="Evening" ${activeShift === "Evening" ? "selected" : ""}>Evening</option>
        </select>
        <button type="button" id="seatLoadBtn" class="secondary">Load Data</button>
        <button type="button" id="seatSaveBtn">Save Seating Plan</button>
        <button type="button" id="seatClearDbBtn" class="ghost">Clear Saved Plan (DB)</button>
        <button type="button" id="seatLockBtn" class="warn">Lock Module</button>
      </div>
    </div>

    <div id="seatErr" class="err"></div>
    <div id="seatOk" class="ok"></div>

    <div class="seat-stack">
      <div class="seat-panel">
        <h4 style="margin:0 0 8px 0;">Rooms &amp; Shift Layout</h4>
        <div class="subbox row">
          <strong class="small">Override:</strong>
          <select id="stOvRoom" style="flex:1;min-width:200px;"><option value="">Pick Room for Override</option></select>
          <button type="button" id="stResetOvBtn" class="warn">Reset Override</button>
        </div>
        <form id="stRoomForm" class="subbox">
          <input id="stRoomId" type="hidden" />
          <div class="row" style="margin-bottom:8px;">
            <input id="stRoomName" placeholder="Room Identifier (e.g. Room No. 26)" required style="flex:1;min-width:180px;" />
            <label class="small fw-bold">Rows:
              <input id="stRowsCount" type="number" min="1" max="12" value="4" style="width:74px;" />
            </label>
            <button type="button" id="stSaveShiftRoomBtn">Save for Date &amp; Shift</button>
            <button type="submit" id="stSaveMasterRoomBtn" class="ghost">Save Master Room</button>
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
            <option value="5">5 Copies</option>
          </select>
          <button type="button" id="spAddRoomBtn" class="secondary">+ Add Room to Rough Plan</button>
          <button type="button" id="spClearBtn" class="ghost">Clear All Rooms</button>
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

        <div id="spCodeOrderBox" class="subbox hidden" style="margin-top:10px;">
          <div class="row" style="justify-content:space-between;">
            <strong class="small">Paper Code Seating Order (Series Safe)</strong>
            <button type="button" id="spResetOrderBtn" class="ghost">Reset Default Order</button>
          </div>
          <div id="spCodeOrderList" class="code-order-grid"></div>
          <div id="spCodeOrderPreview" class="small" style="margin-top:6px;color:#334155;"></div>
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

  const dateEl = container.querySelector("#seatDateInput");
  const shiftEl = container.querySelector("#seatShiftInput");
  const loadBtn = container.querySelector("#seatLoadBtn");
  const ovRoomEl = container.querySelector("#stOvRoom");
  const rowsCountEl = container.querySelector("#stRowsCount");
  const rowInputsEl = container.querySelector("#stRowInputs");

  function renderRowInputs(existing = [7, 7, 7, 7]) {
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
      const rows = ov ? normalizeRows(ov.rows ?? ov.Row ?? b.rows) : b.rows;
      const capacity = ov ? Number(ov.capacity ?? ov.Capacity ?? rowsCapacity(rows)) : b.capacity;
      return { id: b.id, roomName: b.roomName, capacity, rows, isOverride: Boolean(ov) };
    });
  }

  function findRoomConfig(rName) {
    const eff = getEffectiveRooms().sort((a, b) => {
      const na = roomNum(a.roomName);
      const nb = roomNum(b.roomName);
      if (na !== nb) return na - nb;
      return String(a.roomName).localeCompare(String(b.roomName));
    });
    return eff.find((r) => r.roomName === rName) || eff.find((r) => normRoomKey(r.roomName) === normRoomKey(rName)) || null;
  }

  function fillRoomForm(roomId) {
    const base = masterRooms.find((r) => r.id === roomId);
    if (!base) return;
    const ov = shiftOverrides[roomId];
    const rows = ov ? normalizeRows(ov.rows ?? ov.Row ?? base.rows) : base.rows;
    container.querySelector("#stRoomId").value = base.id;
    container.querySelector("#stRoomName").value = base.roomName;
    rowsCountEl.value = rows.length || 4;
    renderRowInputs(rows);
    ovRoomEl.value = base.id;
  }

  function renderRooms() {
    onCounts?.({ rooms: masterRooms.length });
    const eff = getEffectiveRooms();
    const curOv = ovRoomEl.value;
    ovRoomEl.innerHTML = `<option value="">Pick Room for Override</option>` +
      masterRooms.map((r) => `<option value="${esc(r.id)}">${esc(r.roomName)}</option>`).join("");
    if (masterRooms.some((r) => r.id === curOv)) ovRoomEl.value = curOv;

    const listEl = container.querySelector("#stRoomsList");
    if (!eff.length) {
      listEl.innerHTML = `<div class="small" style="padding:10px;color:#64748b;">No rooms configured.</div>`;
    } else {
      listEl.innerHTML = `<table><thead><tr><th>Room</th><th>Cap</th><th>Rows</th><th>Status</th><th>Actions</th></tr></thead><tbody>${
        eff.map((r, i) => `
          <tr>
            <td><b>${esc(r.roomName)}</b></td>
            <td><b>${esc(r.capacity)}</b></td>
            <td>${esc(JSON.stringify(r.rows))}</td>
            <td>${r.isOverride ? '<span class="badge badge-ov">Override</span>' : '<span class="badge badge-base">Master</span>'}</td>
            <td>
              <button type="button" class="ghost rm-mv" data-i="${i}" data-d="-1">▲</button>
              <button type="button" class="ghost rm-mv" data-i="${i}" data-d="1">▼</button>
              <button type="button" class="ghost rm-ed" data-id="${esc(r.id)}">Edit</button>
              <button type="button" class="ghost rm-dl" data-id="${esc(r.id)}">Del</button>
            </td>
          </tr>
        `).join("")
      }</tbody></table>`;

      listEl.querySelectorAll(".rm-ed").forEach((b) => b.addEventListener("click", () => fillRoomForm(b.dataset.id)));
      listEl.querySelectorAll(".rm-dl").forEach((b) => b.addEventListener("click", async () => {
        if (isLocked) return setErr("Module locked hai.");
        if (!confirm("Delete room?")) return;
        await deleteMasterRoom(b.dataset.id);
        setOk("Room deleted.");
      }));
      listEl.querySelectorAll(".rm-mv").forEach((b) => b.addEventListener("click", async () => {
        if (isLocked) return setErr("Module locked hai.");
        const i = Number(b.dataset.i), t = i + Number(b.dataset.d);
        if (t < 0 || t >= masterRooms.length) return;
        const copy = masterRooms.slice();
        [copy[i], copy[t]] = [copy[t], copy[i]];
        await reorderMasterRooms(copy, username);
        setOk("Room order updated.");
      }));
    }

    const sel = container.querySelector("#spRoomSelect");
    const prev = sel.value;
    sel.innerHTML = eff.length
      ? eff.map((r) => `<option value="${esc(r.roomName)}">${esc(r.roomName)} (${esc(r.capacity)} seats)</option>`).join("")
      : `<option value="">Add Room Above First</option>`;
    if (prev && eff.some((r) => r.roomName === prev)) sel.value = prev;
    const rm = findRoomConfig(sel.value);
    container.querySelector("#spRoomMeta").textContent = rm
      ? `Selected: ${formatRoomTitle(rm.roomName)} | Capacity: ${rm.capacity} | Rows: [${(rm.rows || []).join(", ")}]` : "";
  }

  function rebuildPending(keepCustom = true) {
    const seated = new Set(seatingRecords.map((r) => seatPairKey(r.roll, r.code)));
    const indexed = [];
    dayStudents.forEach((st, idx) => {
      if (!seated.has(seatPairKey(st.roll, st.code))) indexed.push({ st, idx });
    });

    const curFrame = makeFrameKey(activeDate, activeShift);
    if (customOrderFrameKey !== curFrame) {
      customOrderFrameKey = curFrame;
      customOrderActive = false;
      customCodeOrder = [];
    }

    if (keepCustom && customOrderActive && customCodeOrder.length) {
      const rank = new Map(customCodeOrder.map((c, i) => [cleanCode(c), i]));
      indexed.sort(
        (a, b) =>
          (rank.get(a.st.code) ?? 999999) - (rank.get(b.st.code) ?? 999999) ||
          String(a.st.roll).localeCompare(String(b.st.roll), undefined, { numeric: true }) ||
          a.idx - b.idx
      );
    } else {
      indexed.sort(
        (a, b) =>
          String(a.st.code).localeCompare(String(b.st.code), undefined, { numeric: true }) ||
          String(a.st.roll).localeCompare(String(b.st.roll), undefined, { numeric: true }) ||
          a.idx - b.idx
      );
    }

    pendingStudents = indexed.map((x) => x.st);
    container.querySelector("#spTotalBadge").textContent = `Loaded: ${dayStudents.length}`;
    container.querySelector("#spRemBadge").textContent = `Remaining: ${pendingStudents.length}`;
    renderCodeOrderPanel();
  }

  function renderCodeOrderPanel() {
    const box = container.querySelector("#spCodeOrderBox");
    const listEl = container.querySelector("#spCodeOrderList");
    const prevEl = container.querySelector("#spCodeOrderPreview");
    const meta = new Map();
    pendingStudents.forEach((st) => {
      const cur = meta.get(st.code) || { code: st.code, count: 0, course: st.course, sem: st.sem, subject: st.subject };
      cur.count += 1;
      meta.set(st.code, cur);
    });
    const codes = [...meta.keys()];
    if (!codes.length) { box.classList.add("hidden"); return; }
    box.classList.remove("hidden");

    const ordered = customCodeOrder.filter((c) => meta.has(c));
    codes.forEach((c) => { if (!ordered.includes(c)) ordered.push(c); });
    customCodeOrder = ordered;

    listEl.innerHTML = customCodeOrder.map((code, i) => {
      const info = meta.get(code);
      return `
        <div class="code-order-card">
          <div>
            <b>QPID ${esc(code)}</b> <span class="badge badge-base">${info.count} Left</span>
            <div class="small" style="color:#64748b;">${esc(info.course || "-")} (Sem ${esc(info.sem || "-")})</div>
          </div>
          <div class="row">
            <button type="button" class="ghost co-mv" data-i="${i}" data-d="-1" ${isLocked || i === 0 ? "disabled" : ""}>▲</button>
            <button type="button" class="ghost co-mv" data-i="${i}" data-d="1" ${isLocked || i === customCodeOrder.length - 1 ? "disabled" : ""}>▼</button>
          </div>
        </div>
      `;
    }).join("");

    listEl.querySelectorAll(".co-mv").forEach((b) => b.addEventListener("click", () => {
      if (isLocked) return setErr("Module locked hai.");
      const i = Number(b.dataset.i), t = i + Number(b.dataset.d);
      if (t < 0 || t >= customCodeOrder.length) return;
      [customCodeOrder[i], customCodeOrder[t]] = [customCodeOrder[t], customCodeOrder[i]];
      customOrderActive = true;
      rebuildPending(true);
      setOk("Paper code seating order updated.");
    }));

    prevEl.textContent = "Next Queue: " + customCodeOrder.map((c) => `${c} (${meta.get(c).count})`).join(" → ");
  }

  function buildRoomSheetHtml(rName, recs) {
    const prof = window.mduPortal?.getProfile?.() || {};
    const college = (prof.collegeName || "GOVT. COLLEGE SAMPLA").toUpperCase();
    const centre = prof.centreCode || "819";
    const roomObj = findRoomConfig(rName);

    const orderedRecs = [...recs].sort(
      (a, b) => (Number(a.row) || 1) - (Number(b.row) || 1) || (Number(a.bench) || 1) - (Number(b.bench) || 1)
    );

    const paperSummary = new Map();
    const byRow = new Map();
    let maxRow = roomObj?.rows?.length || 4;

    orderedRecs.forEach((st) => {
      const meta = studentLookup.byRollCode.get(seatPairKey(st.roll, st.code)) || studentLookup.byCode.get(st.code) || {};
      const course = st.course || meta.course || "-";
      const sem = st.sem || meta.sem || "-";
      const subject = st.subject || meta.subject || "-";
      const key = `${course}_${sem}_${st.code}`;
      const p = paperSummary.get(key) || { course, sem, subject, code: st.code, count: 0 };
      p.count += 1;
      paperSummary.set(key, p);

      const rIdx = Math.max(1, Number(st.row) || 1);
      maxRow = Math.max(maxRow, rIdx);
      if (!byRow.has(rIdx)) byRow.set(rIdx, []);
      byRow.get(rIdx).push(st);
    });

    const summaryHtml = [...paperSummary.values()]
      .map((p) => `<div class="seating-code-row"><b>${esc(p.course)}</b> (Sem ${esc(p.sem)}) • <b>${esc(p.code)} (${p.count})</b> - ${esc(p.subject)}</div>`)
      .join("");

    const colsHtml = Array.from({ length: maxRow }, (_, i) => {
      const rNo = i + 1;
      const list = byRow.get(rNo) || [];
      const itemsHtml = list
        .map((st) => `<div class="seating-col-item"><b>${esc(st.roll)}</b> <small>(${esc(st.code)})</small></div>`)
        .join("");
      return `
        <div class="seating-col">
          <div class="seating-col-hdr">Row ${rNo} (Roll - Code)</div>
          ${itemsHtml || `<div class="seating-col-item" style="color:#64748b;">-</div>`}
        </div>
      `;
    }).join("");

    return `
      <div class="seating-page-sheet">
        <div class="seating-sheet-hdr">
          <div class="seating-hdr-left">${esc(formatRoomTitle(rName))} | Strength: ${orderedRecs.length}</div>
          <div class="seating-hdr-center">${esc(college)} (${esc(centre)})</div>
          <div class="seating-hdr-right">${esc(fmtDate(activeDate))} | ${esc(activeShift)}</div>
        </div>
        <div class="seating-code-line">${summaryHtml}</div>
        <div class="seating-cols-grid" style="grid-template-columns:repeat(${maxRow},minmax(0,1fr));">${colsHtml}</div>
      </div>
    `;
  }

  function joinSheetsWithCut(list) {
    return list.map((html, idx) =>
      idx < list.length - 1
        ? `${html}<div class="seating-cut-divider"><span>✂</span></div>`
        : html
    ).join("");
  }

  function renderPreview() {
    const byRoom = {};
    seatingRecords.forEach((r) => {
      if (!byRoom[r.room]) byRoom[r.room] = [];
      byRoom[r.room].push(r);
    });
    const masterRank = new Map();
    masterRooms.forEach((r, idx) => {
      masterRank.set(String(r.roomName || "").trim(), idx);
      masterRank.set(normRoomKey(r.roomName), idx);
    });

    const sortedRooms = Object.keys(byRoom).sort((a, b) => {
      const ra = masterRank.has(a) ? masterRank.get(a) : masterRank.get(normRoomKey(a));
      const rb = masterRank.has(b) ? masterRank.get(b) : masterRank.get(normRoomKey(b));
      if (ra !== undefined && rb !== undefined && ra !== rb) return ra - rb;
      if (ra !== undefined && rb === undefined) return -1;
      if (ra === undefined && rb !== undefined) return 1;
      const na = parseInt(String(a).replace(/\D+/g, ""), 10) || 0;
      const nb = parseInt(String(b).replace(/\D+/g, ""), 10) || 0;
      return na - nb || String(a).localeCompare(String(b));
    });

    const defCopies = Number(container.querySelector("#spCopies").value) || 2;
    roomSingleHtmlMap = {};
    sortedRooms.forEach((rName) => {
      roomSingleHtmlMap[rName] = buildRoomSheetHtml(rName, byRoom[rName]);
      roomCopiesMap[rName] = getRoomCopies(roomCopiesMap, rName, defCopies);
    });

    const sheetsList = Object.values(roomSingleHtmlMap);
    builtHtml = joinSheetsWithCut(sheetsList);
    container.querySelector("#spPreviewArea").innerHTML = builtHtml || `<p style="color:#64748b;">Koi room seating plan mein add nahi hai.</p>`;
    container.querySelector("#spSummaryText").textContent =
      `${Object.keys(roomSingleHtmlMap).length} rooms (${seatingRecords.length} seats) • Source: ${planSource}`;

    const savedBadge = container.querySelector("#seatSavedBadge");
    if (seatingRecords.length) {
      savedBadge.className = "badge badge-base";
      savedBadge.textContent = isLocked ? `Saved & Locked (${seatingRecords.length})` : `Saved (${seatingRecords.length})`;
    } else {
      savedBadge.className = "badge badge-ov";
      savedBadge.textContent = "No Plan";
    }

    container.querySelector("#spCopiesList").innerHTML = Object.keys(roomSingleHtmlMap).map((rName) => `
      <span class="badge badge-base">
        ${esc(formatRoomTitle(rName))} (${byRoom[rName].length})
        <select class="sp-copy-sel" data-room="${esc(rName)}" style="padding:2px 4px;font-size:11px;margin-left:4px;">
          ${[1, 2, 3, 4, 5].map((n) => `<option value="${n}" ${getRoomCopies(roomCopiesMap, rName, defCopies) === n ? "selected" : ""}>${n}x</option>`).join("")}
        </select>
        <button type="button" class="ghost sp-rm-room" data-room="${esc(rName)}" style="margin-left:4px;">×</button>
      </span>
    `).join("");

    container.querySelectorAll(".sp-copy-sel").forEach((s) => s.addEventListener("change", () => { roomCopiesMap[s.dataset.room] = Number(s.value) || 1; }));
    container.querySelectorAll(".sp-rm-room").forEach((b) => b.addEventListener("click", () => {
      if (isLocked) return setErr("Module locked hai.");
      seatingRecords = seatingRecords.filter((r) => r.room !== b.dataset.room);
      delete roomCopiesMap[b.dataset.room];
      rebuildPending(customOrderActive);
      renderPreview();
    }));
  }

  function applyLock() {
    const b = container.querySelector("#seatLockBadge");
    b.className = isLocked ? "badge badge-ov" : "badge badge-base";
    b.textContent = isLocked ? "Locked" : "Unlocked";
    container.querySelector("#seatLockBtn").textContent = isLocked ? "Unlock Module" : "Lock Module";
    ["#seatSaveBtn", "#seatClearDbBtn", "#spAddRoomBtn", "#spClearBtn", "#stSaveMasterRoomBtn", "#stSaveShiftRoomBtn", "#stResetOvBtn"]
      .forEach((sel) => { container.querySelector(sel).disabled = isLocked; });
    renderCodeOrderPanel();

    const savedBadge = container.querySelector("#seatSavedBadge");
    if (savedBadge) {
      if (seatingRecords.length) {
        savedBadge.className = "badge badge-base";
        savedBadge.textContent = isLocked ? `Saved & Locked (${seatingRecords.length})` : `Saved (${seatingRecords.length})`;
      } else {
        savedBadge.className = "badge badge-ov";
        savedBadge.textContent = "No Plan";
      }
    }
  }

  async function syncLocksForActiveFrame(seq) {
    if (lastLocksRaw) {
      isLocked = extractSeatingLock(lastLocksRaw, activeDate, activeShift);
      applyLock();
    }
    try {
      const code = await getMyCentreCode();
      const snap = await get(ref(rtdb, `centers/${code}/locks`));
      if (destroyed || (seq !== undefined && seq !== loadSeq)) return;
      const raw = snap.exists() ? snap.val() : null;
      lastLocksRaw = raw;
      isLocked = extractSeatingLock(raw, activeDate, activeShift);
      applyLock();
    } catch (_) {}
  }

  async function bindFrame() {
    const seq = ++loadSeq;
    dateEl.value = activeDate;
    shiftEl.value = activeShift;
    container.querySelector("#seatFrameBadge").textContent = `${fmtDate(activeDate)} (${activeShift})`;
    loadBtn.disabled = true;
    loadBtn.textContent = "Loading...";

    try {
      const dayData = await loadExamDayStudents(activeDate, activeShift, username);
      if (destroyed || seq !== loadSeq) return;
      dayStudents = dayData.students || [];
      studentLookup = { byRollCode: dayData.byRollCode, byCode: dayData.byCode };
      onCounts?.({ students: dayStudents.length });

      const saved = await loadSavedSeatingState(activeDate, activeShift, username, studentLookup);
      if (destroyed || seq !== loadSeq) return;
      seatingRecords = Array.isArray(saved.records) ? saved.records : [];
      roomCopiesMap = saved.roomCopiesMap || {};
      planSource = seatingRecords.length ? (saved.source || "seatingPlans") : "None";

      await syncLocksForActiveFrame(seq);
      rebuildPending(false);
      renderPreview();
    } catch (e) {
      if (!destroyed && seq === loadSeq) setErr(e.message || "Load failed.");
    } finally {
      if (!destroyed && seq === loadSeq) { loadBtn.disabled = false; loadBtn.textContent = "Load Data"; }
    }

    unsubOverrides?.();
    unsubOverrides = subscribeShiftRoomOverrides(activeDate, activeShift, (ov) => {
      if (destroyed || seq !== loadSeq) return;
      shiftOverrides = ov || {};
      renderRooms();
      renderPreview();
    });
  }

  loadBtn.addEventListener("click", () => {
    activeDate = normDateISO(dateEl.value) || activeDate;
    activeShift = normShift(shiftEl.value || activeShift);
    bindFrame();
  });

  rowsCountEl.addEventListener("change", () => renderRowInputs(readRowInputs()));
  ovRoomEl.addEventListener("change", () => ovRoomEl.value && fillRoomForm(ovRoomEl.value));
  container.querySelector("#stClearRoomBtn").addEventListener("click", () => {
    container.querySelector("#stRoomForm").reset();
    container.querySelector("#stRoomId").value = "";
    renderRowInputs([7, 7, 7, 7]);
  });

  container.querySelector("#stRoomForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (isLocked) return setErr("Module locked hai.");
    const rows = readRowInputs();
    await saveMasterRoom({ id: container.querySelector("#stRoomId").value, roomName: container.querySelector("#stRoomName").value, capacity: rowsCapacity(rows), rows, username });
    setOk("Master room saved.");
  });

  container.querySelector("#stSaveShiftRoomBtn").addEventListener("click", async () => {
    if (isLocked) return setErr("Module locked hai.");
    const id = container.querySelector("#stRoomId").value || ovRoomEl.value;
    if (!id) return setErr("Select a room first.");
    const rows = readRowInputs();
    await saveShiftRoomOverride({ date: activeDate, shift: activeShift, roomId: id, capacity: rowsCapacity(rows), rows, username });
    setOk("Shift override saved.");
  });

  container.querySelector("#stResetOvBtn").addEventListener("click", async () => {
    if (isLocked) return setErr("Module locked hai.");
    const id = container.querySelector("#stRoomId").value || ovRoomEl.value;
    if (!id) return setErr("Select a room first.");
    await resetShiftRoomOverride(activeDate, activeShift, id);
    fillRoomForm(id);
    setOk("Shift override reset.");
  });

  container.querySelector("#spRoomSelect").addEventListener("change", renderRooms);
  container.querySelector("#spResetOrderBtn").addEventListener("click", () => {
    if (isLocked) return setErr("Module locked hai.");
    customOrderActive = false;
    rebuildPending(false);
  });

  container.querySelector("#spAddRoomBtn").addEventListener("click", () => {
    if (isLocked) return setErr("Module locked hai.");
    const rName = container.querySelector("#spRoomSelect").value;
    const room = findRoomConfig(rName);
    if (!room) return setErr("Room select karein.");
    if (seatingRecords.some((x) => normRoomKey(x.room) === normRoomKey(rName))) return setErr(`${formatRoomTitle(rName)} already added hai.`);
    if (!pendingStudents.length) return setErr("Remaining students 0 hain.");

    const caps = room.rows?.length ? room.rows : [7, 7, 7, 7];
    const slice = pendingStudents.splice(0, rowsCapacity(caps));
    let idx = 0;
    caps.forEach((cap, rIdx) => {
      for (let bIdx = 0; bIdx < cap && idx < slice.length; bIdx++, idx++) {
        const st = slice[idx];
        seatingRecords.push({ roll: st.roll, code: st.code, course: st.course, sem: st.sem, subject: st.subject, room: room.roomName, row: String(rIdx + 1), bench: String(bIdx + 1) });
      }
    });
    roomCopiesMap[room.roomName] = Number(container.querySelector("#spCopies").value) || 2;
    planSource = "Draft";
    rebuildPending(customOrderActive);
    renderPreview();
    setOk(`${formatRoomTitle(room.roomName)} added (${slice.length} seats).`);
  });

  container.querySelector("#spClearBtn").addEventListener("click", () => {
    if (isLocked) return setErr("Module locked hai.");
    seatingRecords = [];
    roomCopiesMap = {};
    customOrderActive = false;
    planSource = "Cleared";
    rebuildPending(false);
    renderPreview();
    setOk("All rooms cleared from screen.");
  });

  container.querySelector("#seatClearDbBtn").addEventListener("click", async () => {
    if (isLocked) return setErr("Pehle module Unlock karein.");
    if (!confirm(`${fmtDate(activeDate)} (${activeShift}) ka saved seating plan database se permanently delete karein?`)) return;
    try {
      const code = await getMyCentreCode();
      const fk = makeFrameKey(activeDate, activeShift);
      await remove(ref(rtdb, `centers/${code}/seatingPlans/${fk}`));
      seatingRecords = [];
      roomCopiesMap = {};
      customOrderActive = false;
      planSource = "None";
      rebuildPending(false);
      renderPreview();
      setOk(`Database se ${fmtDate(activeDate)} (${activeShift}) ka seating plan clear ho gaya. Ab naya plan bana kar Save karein.`);
    } catch (e) {
      setErr(e.message || "Database clear failed.");
    }
  });

  container.querySelector("#seatSaveBtn").addEventListener("click", async () => {
    if (isLocked) return setErr("Module locked hai.");
    if (!seatingRecords.length) return setErr("Save karne se pehle kam se kam 1 room add karein.");
    const saveBtn = container.querySelector("#seatSaveBtn");
    const prevText = saveBtn.textContent;
    saveBtn.disabled = true;
    saveBtn.textContent = "Saving...";
    try {
      const cleanCopies = {};
      Object.entries(roomCopiesMap || {}).forEach(([k, v]) => {
        const sk = sanitizeDbKey(k);
        if (sk) cleanCopies[sk] = Number(v) || 1;
      });
      const res = await saveSeatingPlanToRTDB({
        date: activeDate,
        shift: activeShift,
        username,
        records: seatingRecords,
        roomCopiesMap: cleanCopies
      });
      planSource = "seatingPlans";
      renderPreview();
      applyLock();
      setOk(`Seating plan saved (${res.count} seats).`);
    } catch (e) {
      setErr(e?.message || "Seating plan save nahi ho paya.");
    } finally {
      saveBtn.textContent = prevText;
      saveBtn.disabled = isLocked;
    }
  });

  container.querySelector("#seatLockBtn").addEventListener("click", async () => {
    const nextLocked = !isLocked;
    isLocked = nextLocked;
    applyLock();
    await saveFrameModuleLock(activeDate, activeShift, "seating", nextLocked, username);

    if (!nextLocked) {
      try {
        const code = await getMyCentreCode();
        const locksRef = ref(rtdb, `centers/${code}/locks`);
        const snap = await get(locksRef);
        if (snap.exists()) {
          const raw = snap.val() || {};
          const targetDate = normDateISO(activeDate);
          const targetShift = normShift(activeShift).toLowerCase();
          const fkLower = `${targetDate}_${targetShift}`;

          const updates = {};
          Object.entries(raw).forEach(([k, item]) => {
            const kl = String(k).trim().toLowerCase();
            if (kl === fkLower && item && typeof item === "object" && item.seating !== undefined) {
              if (typeof item.seating === "object") {
                updates[`${k}/seating/locked`] = false;
              } else {
                updates[`${k}/seating`] = false;
              }
            }
            if (item && typeof item === "object") {
              const mod = String(item.ModuleKey ?? item.moduleKey ?? "").trim().toLowerCase();
              const dt = normDateISO(item.Date ?? item.date ?? "");
              const sh = String(item.Shift ?? item.shift ?? "").trim().toLowerCase();
              if (mod === "seating" && dt === targetDate && sh === targetShift) {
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

    await syncLocksForActiveFrame();
  });

  container.querySelector("#spPrintBtn").addEventListener("click", () => {
    const orient = container.querySelector("#spOrient").value;
    const sheets = [];
    Object.entries(roomSingleHtmlMap).forEach(([rName, html]) => {
      const c = getRoomCopies(roomCopiesMap, rName, 1);
      for (let i = 0; i < c; i++) sheets.push(html);
    });
    if (!sheets.length) return setErr("Print ke liye pehle kam se kam 1 room add karein.");

    const isLandscape = orient === "landscape";
    const pageHeightMm = isLandscape ? 200 : 287; // A4 minus 5mm top/bottom margins
    const pageWidthMm = isLandscape ? 287 : 200;

    const w = window.open("", "_blank");
    const rawItemsHtml = sheets.map((h) => `<div class="raw-room-item">${h}</div>`).join("");

    w.document.write(`<!DOCTYPE html><html><head><title>Seating Plan</title><style>
      @page{size:A4 ${orient};margin:5mm;}
      html,body{font-family:Cambria,Georgia,"Times New Roman",serif;color:#000;margin:0;padding:0;background:#fff;}
      #measure-wrap{position:absolute;left:-9999px;top:0;width:${pageWidthMm}mm;visibility:hidden;}
      .seat-print-page{
        height:${pageHeightMm}mm;
        width:${pageWidthMm}mm;
        display:flex;
        flex-direction:column;
        justify-content:space-evenly;
        align-items:stretch;
        box-sizing:border-box;
        page-break-after:always;
        break-after:page;
      }
      .seat-print-page:last-child{page-break-after:auto;break-after:auto;}
      .seating-page-sheet{
        font-family:Cambria,Georgia,"Times New Roman",serif;
        padding:5px 7px;
        border:1px solid #000;
        border-radius:4px;
        box-sizing:border-box;
        page-break-inside:avoid;
        break-inside:avoid;
        background:#fff;
      }
      .seating-sheet-hdr{display:flex;align-items:baseline;justify-content:space-between;gap:8px;border-bottom:1.5px solid #000;padding-bottom:3px;margin-bottom:4px;font-weight:700;font-size:14px;}
      .seating-hdr-left{font-size:14px;font-weight:700;white-space:nowrap;}
      .seating-hdr-center{font-size:14px;font-weight:700;text-align:center;flex:1;white-space:normal;word-break:break-word;}
      .seating-hdr-right{font-size:14px;font-weight:700;white-space:nowrap;text-align:right;}
      .seating-code-line{display:flex;flex-direction:column;gap:1px;font-size:10px;line-height:1.2;margin-bottom:4px;}
      .seating-code-row{white-space:normal;word-break:break-word;overflow-wrap:anywhere;}
      .seating-cols-grid{display:grid;gap:6px;align-items:start;}
      .seating-col-hdr{font-size:11px;font-weight:700;border-bottom:1px solid #000;padding-bottom:1px;margin-bottom:2px;text-align:center;}
      .seating-col-item{font-family:Cambria,Georgia,"Times New Roman",serif;line-height:1.2;text-align:center;white-space:normal;word-break:break-word;}
      .seating-col-item b{font-size:15px;font-weight:700;letter-spacing:0.1px;}
      .seating-col-item small{font-size:13px;font-weight:400;}
      .seating-cut-divider{position:relative;width:100%;border-top:1.5px dashed #000;margin:0;text-align:center;height:0;overflow:visible;}
      .seating-cut-divider span{position:relative;top:-10px;background:#fff;padding:0 6px;font-size:12px;line-height:1;}
    </style></head><body>
      <div id="measure-wrap">${rawItemsHtml}</div>
      <div id="pages-root"></div>
      <script>
        (function() {
          const measureWrap = document.getElementById("measure-wrap");
          const pagesRoot = document.getElementById("pages-root");
          const items = Array.from(measureWrap.querySelectorAll(".raw-room-item"));

          // Measure usable height in pixels using a temp mm probe
          const probe = document.createElement("div");
          probe.style.height = "${pageHeightMm}mm";
          probe.style.position = "absolute";
          probe.style.visibility = "hidden";
          document.body.appendChild(probe);
          const maxPagePx = probe.getBoundingClientRect().height;
          document.body.removeChild(probe);

          const minGapPx = 18; // minimum space for cut line & scissors between rooms
          const pages = [];
          let cur = [];
          let curHeight = 0;

          items.forEach((el) => {
            const h = Math.ceil(el.getBoundingClientRect().height);
            const needed = cur.length === 0 ? h : (curHeight + minGapPx + h);
            if (cur.length > 0 && needed > maxPagePx) {
              pages.push(cur);
              cur = [{ html: el.innerHTML, h }];
              curHeight = h;
            } else {
              cur.push({ html: el.innerHTML, h });
              curHeight = needed;
            }
          });
          if (cur.length) pages.push(cur);

          pagesRoot.innerHTML = pages.map((group) => {
            const body = group.map((g, idx) =>
              idx < group.length - 1
                ? g.html + '<div class="seating-cut-divider"><span>✂</span></div>'
                : g.html
            ).join("");
            return '<div class="seat-print-page">' + body + '</div>';
          }).join("");

          measureWrap.remove();
          setTimeout(() => window.print(), 250);
        })();
      <\/script>
    </body></html>`);
    w.document.close();
  });

  container.querySelector("#spExcelBtn").addEventListener("click", () => {
    if (typeof window.XLSX === "undefined" || !seatingRecords.length) return;
    const aoa = [["Room", "Row", "Bench", "Roll No", "Paper Code", "Course", "Sem", "Subject"],
      ...seatingRecords.map((r) => [r.room, r.row, r.bench, r.roll, r.code, r.course, r.sem, r.subject])];
    const wb = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(aoa), "Seating_Plan");
    window.XLSX.writeFile(wb, `Seating_${activeDate}_${activeShift}.xlsx`);
  });

  renderRowInputs([7, 7, 7, 7]);
  unsubRooms = subscribeRoomsMaster((list) => {
    if (!destroyed) {
      masterRooms = [...(list || [])].sort((a, b) => {
        const na = roomNum(a.roomName);
        const nb = roomNum(b.roomName);
        if (na !== nb) return na - nb;
        return String(a.roomName).localeCompare(String(b.roomName));
      });
      renderRooms();
      renderPreview();
    }
  }, username);
  unsubLocks = subscribeCenterSection("locks", (raw) => {
    if (destroyed) return;
    lastLocksRaw = raw;
    isLocked = extractSeatingLock(raw, activeDate, activeShift);
    applyLock();
  });

  if (window.mduPortal?.onFrameChange) {
    unsubFrame = window.mduPortal.onFrameChange((next) => {
      if (next.view && next.view !== "seating") return;
      activeDate = normDateISO(next.date) || activeDate;
      activeShift = normShift(next.shift || activeShift);
      bindFrame();
    });
  }

  bindFrame();

  return () => {
    destroyed = true;
    [unsubRooms, unsubOverrides, unsubLocks, unsubFrame].forEach((fn) => fn?.());
  };
}
