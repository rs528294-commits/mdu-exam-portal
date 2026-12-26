import {
  subscribeCenterSection,
  getMyCentreCode
} from "../services/center-db.service.js";
import { ref, set } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { rtdb } from "../config/firebase-config.js";
import {
  normalizeDateISO,
  loadEffectiveRoomsForFrame,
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

export function mountSeatingStudio(container, { username, frame, onCounts }) {
  let activeDate = normalizeDateISO(frame?.date) || new Date().toISOString().slice(0, 10);
  let activeShift = normShift(frame?.shift || "Morning");
  let isLocked = false;

  let roomsMaster = [];
  let editRoomIdx = -1;

  let dayStudents = [];
  let pendingStudents = [];
  let seatingRecords = [];
  let roomCopiesMap = {};
  let roomSingleHtmlMap = {};
  let builtHtml = "";

  let unsubRooms = null;
  let unsubPlans = null;
  let unsubLocks = null;
  let unsubFrame = null;
  let destroyed = false;

  container.innerHTML = `
    <style>
      .seat-split { display: grid; grid-template-columns: repeat(auto-fit, minmax(360px, 1fr)); gap: 14px; }
      .seat-panel { background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 10px; padding: 14px; }
      .seat-rows-box { display: flex; flex-wrap: wrap; gap: 8px; margin: 8px 0; }
      .seat-room-list { max-height: 240px; overflow: auto; border: 1px solid #e2e8f0; border-radius: 8px; background: #fff; margin-top: 8px; }
      .seat-room-item { display: flex; justify-content: space-between; align-items: center; padding: 8px 10px; border-bottom: 1px solid #f1f5f9; gap: 8px; }
      .seat-preview { margin-top: 14px; border: 1.5px solid #0f172a; border-radius: 10px; padding: 16px; background: #fff; color: #000; }
      .seating-page-sheet { border: 1.5px solid #000; padding: 10px; margin-bottom: 12px; page-break-inside: avoid; }
      .seating-page-sheet table { width: 100%; border-collapse: collapse; table-layout: fixed; text-align: center; }
      .seating-page-sheet th, .seating-page-sheet td { border: 1px solid #000; padding: 4px; font-size: 12px; }
    </style>

    <div class="subbox row" style="justify-content:space-between;">
      <div class="row">
        <h3 style="margin:0;">2. Seating Plan Studio (Room Setup + Allocation)</h3>
        <span id="seatFrameBadge" class="badge badge-base">${esc(fmtDate(activeDate))} (${esc(activeShift)})</span>
        <span id="seatLockBadge" class="badge badge-base">Unlocked</span>
      </div>
      <div class="row">
        <button type="button" id="seatSaveBtn">Save Seating Plan</button>
        <button type="button" id="seatLockBtn" class="warn">Lock Module</button>
      </div>
    </div>

    <div id="seatErr" class="err"></div>
    <div id="seatOk" class="ok"></div>

    <div class="seat-split">
      <!-- LEFT 50%: ROOM MASTER SETUP -->
      <div class="seat-panel">
        <h4 style="margin:0 0 8px 0;">Room Master Setup (Rooms &amp; Row Capacity)</h4>
        <div class="row">
          <input id="rmName" placeholder="Room Name (e.g. 13)" style="flex:1;min-width:120px;" />
          <input id="rmRowsCount" type="number" min="1" max="10" value="4" style="width:85px;" title="Rows Count" />
          <button type="button" id="rmSaveBtn">Add Room</button>
          <button type="button" id="rmCancelBtn" class="ghost hidden">Cancel</button>
        </div>
        <div id="rmRowInputs" class="seat-rows-box"></div>
        <div id="rmList" class="seat-room-list"></div>
      </div>

      <!-- RIGHT 50%: SEATING PLAN GENERATION -->
      <div class="seat-panel">
        <h4 style="margin:0 0 8px 0;">Seating Plan Generation</h4>
        <div class="row">
          <select id="spRoomSelect" style="flex:1;min-width:180px;"></select>
          <select id="spCopies" style="width:115px;">
            <option value="1">1 Copy</option>
            <option value="2" selected>2 Copies</option>
            <option value="3">3 Copies</option>
            <option value="4">4 Copies</option>
          </select>
          <button type="button" id="spAddRoomBtn" class="secondary">+ Add Room</button>
        </div>
        <div id="spRoomMeta" class="small" style="margin-top:8px;color:#475569;"></div>

        <div class="row" style="margin-top:10px;justify-content:space-between;">
          <span class="badge badge-base" id="spTotalBadge">Loaded: 0</span>
          <span class="badge badge-ov" id="spRemBadge">Remaining: 0</span>
          <button type="button" id="spClearBtn" class="ghost">Clear Rough Plan</button>
        </div>

        <div id="spCopiesList" class="row" style="margin-top:10px;"></div>

        <div class="row" style="margin-top:12px;">
          <select id="spOrient">
            <option value="portrait">A4 Portrait</option>
            <option value="landscape">A4 Landscape</option>
          </select>
          <button type="button" id="spPrintBtn">Print / Save PDF</button>
          <button type="button" id="spExcelBtn" class="secondary">Download Excel (.xlsx)</button>
        </div>
      </div>
    </div>

    <!-- BOTTOM: OFFICIAL PRINT PREVIEW -->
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

  const rmNameEl = container.querySelector("#rmName");
  const rmRowsCountEl = container.querySelector("#rmRowsCount");
  const rmRowInputsEl = container.querySelector("#rmRowInputs");

  function renderRowInputs(values = [7, 7, 7, 7]) {
    const count = Math.max(1, Math.min(10, Number(rmRowsCountEl.value) || values.length || 4));
    rmRowsCountEl.value = count;
    rmRowInputsEl.innerHTML = Array.from({ length: count }, (_, i) => `
      <label class="small">R${i + 1}:
        <input type="number" class="rm-row-val" min="1" max="50" value="${Number(values[i] ?? 7)}" style="width:62px;" />
      </label>
    `).join("");
  }

  function readRowCapacities() {
    const vals = [...rmRowInputsEl.querySelectorAll(".rm-row-val")].map((el) => Math.max(1, Number(el.value) || 7));
    return vals.length ? vals : [7, 7, 7, 7];
  }

  async function persistRoomsMaster(nextRooms) {
    const centreCode = await getMyCentreCode();
    await set(ref(rtdb, `centers/${centreCode}/rooms`), nextRooms);
  }

  function renderRoomsMaster() {
    const listEl = container.querySelector("#rmList");
    onCounts?.({ rooms: roomsMaster.length });

    if (!roomsMaster.length) {
      listEl.innerHTML = `<div class="small" style="padding:10px;color:#64748b;">Koi room configured nahi hai.</div>`;
    } else {
      listEl.innerHTML = roomsMaster.map((r, i) => `
        <div class="seat-room-item">
          <div>
            <b>Room ${esc(r.name)}</b>
            <span class="badge badge-base">Cap: ${esc(r.capacity)}</span>
            <div class="small" style="color:#64748b;">Rows: [${esc((r.rows || []).join(", "))}]</div>
          </div>
          <div class="row">
            <button type="button" class="ghost rm-up" data-i="${i}">▲</button>
            <button type="button" class="ghost rm-dn" data-i="${i}">▼</button>
            <button type="button" class="ghost rm-ed" data-i="${i}">Edit</button>
            <button type="button" class="ghost rm-dl" data-i="${i}">Del</button>
          </div>
        </div>
      `).join("");
    }

    listEl.querySelectorAll(".rm-up").forEach((b) => b.addEventListener("click", async () => {
      const i = Number(b.dataset.i);
      if (i <= 0 || isLocked) return;
      const copy = [...roomsMaster];
      [copy[i - 1], copy[i]] = [copy[i], copy[i - 1]];
      await persistRoomsMaster(copy);
    }));

    listEl.querySelectorAll(".rm-dn").forEach((b) => b.addEventListener("click", async () => {
      const i = Number(b.dataset.i);
      if (i >= roomsMaster.length - 1 || isLocked) return;
      const copy = [...roomsMaster];
      [copy[i + 1], copy[i]] = [copy[i], copy[i + 1]];
      await persistRoomsMaster(copy);
    }));

    listEl.querySelectorAll(".rm-ed").forEach((b) => b.addEventListener("click", () => {
      const r = roomsMaster[Number(b.dataset.i)];
      if (!r) return;
      editRoomIdx = Number(b.dataset.i);
      rmNameEl.value = r.name;
      rmRowsCountEl.value = (r.rows || [7, 7, 7, 7]).length;
      renderRowInputs(r.rows || [7, 7, 7, 7]);
      container.querySelector("#rmSaveBtn").textContent = "Update Room";
      container.querySelector("#rmCancelBtn").classList.remove("hidden");
    }));

    listEl.querySelectorAll(".rm-dl").forEach((b) => b.addEventListener("click", async () => {
      if (isLocked) return setErr("Module locked hai.");
      const copy = roomsMaster.filter((_, idx) => idx !== Number(b.dataset.i));
      await persistRoomsMaster(copy);
    }));

    const sel = container.querySelector("#spRoomSelect");
    const prev = sel.value;
    sel.innerHTML = roomsMaster.length
      ? roomsMaster.map((r) => `<option value="${esc(r.name)}">${esc(r.name)} (${esc(r.capacity)} seats)</option>`).join("")
      : `<option value="">Add Room on Left First</option>`;
    if (prev && roomsMaster.some((r) => r.name === prev)) sel.value = prev;
    updateRoomMeta();
  }

  function updateRoomMeta() {
    const rName = container.querySelector("#spRoomSelect").value;
    const room = roomsMaster.find((r) => r.name === rName);
    container.querySelector("#spRoomMeta").textContent = room
      ? `Selected: Room ${room.name} | Capacity: ${room.capacity} | Rows: [${(room.rows || []).join(", ")}]`
      : "";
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
    const roomObj = roomsMaster.find((r) => r.name === rName);
    const rowCaps = roomObj?.rows?.length ? roomObj.rows : [7, 7, 7, 7];
    const numRows = rowCaps.length;
    const maxBenches = Math.max(...rowCaps, 1);

    const matrix = {};
    rowsList.forEach((st) => {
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
        <div class="row" style="justify-content:space-between;border-bottom:1px solid #000;padding-bottom:4px;margin-bottom:6px;">
          <b>Room ${esc(rName)} | Strength: ${rowsList.length}</b>
          <b>${esc(college)} (${esc(centre)})</b>
          <b>${esc(fmtDate(activeDate))} | ${esc(activeShift)}</b>
        </div>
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
    container.querySelector("#spSummaryText").textContent = `${Object.keys(roomSingleHtmlMap).length} rooms allocated (${seatingRecords.length} seats)`;

    container.querySelector("#spCopiesList").innerHTML = Object.keys(roomSingleHtmlMap).map((rName) => `
      <span class="badge badge-base">
        Room ${esc(rName)} (${byRoom[rName].length})
        <select class="sp-copy-sel" data-room="${esc(rName)}" style="padding:2px 4px;font-size:11px;margin-left:4px;">
          ${[1, 2, 3, 4].map((n) => `<option value="${n}" ${(roomCopiesMap[rName] || 2) === n ? "selected" : ""}>${n}x</option>`).join("")}
        </select>
      </span>
    `).join("");

    container.querySelectorAll(".sp-copy-sel").forEach((sel) =>
      sel.addEventListener("change", () => { roomCopiesMap[sel.dataset.room] = Number(sel.value) || 1; })
    );
  }

  function applyLock() {
    const badge = container.querySelector("#seatLockBadge");
    badge.className = isLocked ? "badge badge-ov" : "badge badge-base";
    badge.textContent = isLocked ? "Locked" : "Unlocked";
    container.querySelector("#seatLockBtn").textContent = isLocked ? "Unlock Module" : "Lock Module";
    container.querySelector("#seatSaveBtn").disabled = isLocked;
    container.querySelector("#spAddRoomBtn").disabled = isLocked;
    container.querySelector("#spClearBtn").disabled = isLocked;
    container.querySelector("#rmSaveBtn").disabled = isLocked;
  }

  rmRowsCountEl.addEventListener("change", () => renderRowInputs(readRowCapacities()));
  container.querySelector("#rmCancelBtn").addEventListener("click", () => {
    editRoomIdx = -1;
    rmNameEl.value = "";
    container.querySelector("#rmSaveBtn").textContent = "Add Room";
    container.querySelector("#rmCancelBtn").classList.add("hidden");
  });

  container.querySelector("#rmSaveBtn").addEventListener("click", async () => {
    if (isLocked) return setErr("Module locked hai.");
    const name = rmNameEl.value.trim();
    if (!name) return setErr("Room name dalein.");
    const rows = readRowCapacities();
    const roomObj = { name, capacity: rows.reduce((a, b) => a + b, 0), rows };
    const next = [...roomsMaster];
    if (editRoomIdx >= 0 && editRoomIdx < next.length) next[editRoomIdx] = roomObj;
    else next.push(roomObj);
    editRoomIdx = -1;
    rmNameEl.value = "";
    container.querySelector("#rmSaveBtn").textContent = "Add Room";
    container.querySelector("#rmCancelBtn").classList.add("hidden");
    await persistRoomsMaster(next);
    setOk("Room master saved to RTDB.");
  });

  container.querySelector("#spRoomSelect").addEventListener("change", updateRoomMeta);

  container.querySelector("#spAddRoomBtn").addEventListener("click", () => {
    if (isLocked) return setErr("Module locked hai.");
    const rName = container.querySelector("#spRoomSelect").value;
    const room = roomsMaster.find((r) => r.name === rName);
    if (!room) return setErr("Room select karein.");
    if (seatingRecords.some((x) => x.room === rName)) return setErr(`Room ${rName} already added hai.`);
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
          room: rName, row: rIdx + 1, bench: bIdx + 1
        });
      }
    });
    roomCopiesMap[rName] = Number(container.querySelector("#spCopies").value) || 2;
    rebuildPending();
    renderPlanPreview();
    setOk(`Room ${rName} added (${slice.length} seats).`);
  });

  container.querySelector("#spClearBtn").addEventListener("click", () => {
    if (isLocked) return setErr("Module locked hai.");
    seatingRecords = [];
    roomCopiesMap = {};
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
    w.document.write(`<!DOCTYPE html><html><head><title>Seating Plan</title><style>@page{size:A4 ${orient};margin:6mm;}body{font-family:Arial,sans-serif;color:#000;}.seating-page-sheet{border:1.5px solid #000;padding:8px;margin-bottom:8px;page-break-inside:avoid;}table{width:100%;border-collapse:collapse;table-layout:fixed;text-align:center;}th,td{border:1px solid #000;padding:3px;font-size:11px;}</style></head><body>${pages.join("") || builtHtml}<script>setTimeout(()=>window.print(),300)<\/script></body></html>`);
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

  async function bindFrame() {
    container.querySelector("#seatFrameBadge").textContent = `${fmtDate(activeDate)} (${activeShift})`;
    const dayRes = await loadExamDayStudents(activeDate, activeShift);
    if (destroyed) return;
    dayStudents = Array.isArray(dayRes?.students) ? dayRes.students : [];
    onCounts?.({ students: dayStudents.length });

    unsubPlans?.();
    unsubLocks?.();

    unsubPlans = subscribeCenterSection("seatingPlans", (raw) => {
      if (destroyed) return;
      const fk = frameKey(activeDate, activeShift);
      const entry = raw?.[fk] || Object.entries(raw || {}).find(([k]) => k.toLowerCase() === fk.toLowerCase())?.[1] || null;
      seatingRecords = Array.isArray(entry?.records) ? entry.records : [];
      roomCopiesMap = entry?.roomCopiesMap && typeof entry.roomCopiesMap === "object" ? { ...entry.roomCopiesMap } : {};
      rebuildPending();
      renderPlanPreview();
    });

    unsubLocks = subscribeCenterSection("locks", (raw) => {
      if (destroyed) return;
      const fk = frameKey(activeDate, activeShift);
      const flag = raw?.[fk]?.seating ?? raw?.[fk]?.locked;
      isLocked = flag === true || String(flag).toLowerCase() === "true";
      applyLock();
    });

    rebuildPending();
    renderPlanPreview();
  }

  renderRowInputs();

  unsubRooms = subscribeCenterSection("rooms", async (raw) => {
    if (destroyed) return;
    if (Array.isArray(raw)) roomsMaster = raw;
    else if (raw && typeof raw === "object") roomsMaster = Object.values(raw).filter((x) => x && typeof x === "object" && x.name);
    else roomsMaster = await loadEffectiveRoomsForFrame(activeDate, activeShift);
    renderRoomsMaster();
    renderPlanPreview();
  });

  if (window.mduPortal?.onFrameChange) {
    unsubFrame = window.mduPortal.onFrameChange((next) => {
      if (next.view && next.view !== "seating") return;
      activeDate = normalizeDateISO(next.date) || activeDate;
      activeShift = normShift(next.shift || activeShift);
      bindFrame();
    });
  }

  bindFrame();

  return () => {
    destroyed = true;
    unsubRooms?.();
    unsubPlans?.();
    unsubLocks?.();
    unsubFrame?.();
  };
}
