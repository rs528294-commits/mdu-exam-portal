import {
  loadExamDayStudents,
  loadEffectiveRoomsForFrame,
  subscribeSeatingFrame,
  saveSeatingFrame,
  clearSeatingFrame,
  normCode,
  seatPairKey
} from "../services/seating.service.js";
import { subscribeFrameLocks, saveFrameModuleLock } from "../services/master-control.service.js";

function escHtml(v) {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtDate(iso) {
  if (!iso) return "";
  const p = String(iso).split("-");
  return p.length === 3 && p[0].length === 4 ? `${p[2]}-${p[1]}-${p[0]}` : iso;
}

function computeEffectiveRowCaps(baseRowCaps, seatMatrix) {
  const base = Array.isArray(baseRowCaps) ? baseRowCaps.map((v) => Number(v) || 0) : [7, 7, 7, 7];
  const savedRows = Object.keys(seatMatrix || {}).map(Number).filter((n) => !Number.isNaN(n) && n >= 0);
  const totalRows = Math.max(base.length, savedRows.length ? Math.max(...savedRows) + 1 : 0, 1);
  return Array.from({ length: totalRows }, (_, rIdx) => {
    const cfgCap = base[rIdx] || 0;
    const bKeys = seatMatrix?.[rIdx]
      ? Object.keys(seatMatrix[rIdx]).map(Number).filter((n) => !Number.isNaN(n) && n >= 0)
      : [];
    return Math.max(cfgCap, bKeys.length ? Math.max(...bKeys) + 1 : 0);
  });
}

export function mountSeatingStudio(container, { username, frame, onCounts }) {
  let activeDate = frame?.date || new Date().toISOString().slice(0, 10);
  let activeShift = frame?.shift || "Morning";
  let isLocked = false;

  let configuredRooms = [];
  let dayStudents = [];
  let pendingStudents = [];
  let records = [];
  let roomCopiesMap = {};
  let roomHtmlMap = {};

  let customCodeOrder = [];
  let customOrderActive = false;
  let orderFrameKey = "";

  let unsubSeating = null;
  let unsubLocks = null;
  let unsubFrame = null;
  let destroyed = false;

  container.innerHTML = `
    <div class="subbox">
      <div class="row" style="justify-content:space-between;">
        <div class="row">
          <h3 style="margin:0;">🪑 Seating Plan Studio</h3>
          <span id="sbStatusBadge" class="badge badge-base">Loading...</span>
        </div>
        <div class="row">
          <button type="button" id="sbSaveBtn">💾 Save Seating Plan</button>
          <button type="button" id="sbLockBtn" class="warn">🔓 Lock Module</button>
        </div>
      </div>
    </div>

    <div id="sbErr" class="err"></div>
    <div id="sbOk" class="ok"></div>

    <div class="subbox">
      <div class="row">
        <select id="sbRoom" style="min-width:210px;"></select>
        <select id="sbCopies" style="width:120px;">
          <option value="1">1 Copy</option>
          <option value="2" selected>2 Copies</option>
          <option value="3">3 Copies</option>
          <option value="4">4 Copies</option>
          <option value="5">5 Copies</option>
        </select>
        <div id="sbRoomPreview" class="small" style="flex:1;color:#475569;"></div>
        <button type="button" id="sbAddRoomBtn" class="secondary">+ Add Room to Rough Plan</button>
      </div>
    </div>

    <div class="subbox row" style="justify-content:space-between;">
      <span id="sbLoadedText" class="small"><b>Loaded: 0</b></span>
      <span id="sbRemainingText" class="small" style="color:#b91c1c;"><b>Remaining: 0</b></span>
    </div>

    <div id="sbCodeOrderBox" class="subbox hidden">
      <div class="row" style="justify-content:space-between;margin-bottom:8px;">
        <div>
          <strong>🔢 Paper Code Seating Order</strong>
          <span id="sbOrderBadge" class="badge badge-base">Default Order</span>
        </div>
        <button type="button" id="sbResetOrderBtn" class="ghost">↺ Default Order</button>
      </div>
      <div id="sbCodeOrderList" class="row"></div>
      <div id="sbCodeQueue" class="small" style="margin-top:8px;"></div>
    </div>

    <div id="sbCopiesBox" class="subbox hidden">
      <div class="row" style="justify-content:space-between;margin-bottom:8px;">
        <div>
          <strong>📑 Room-Wise Copies &amp; Rough Edit</strong>
          <span id="sbSlipsBadge" class="badge badge-base">0 Slips</span>
        </div>
        <div class="row">
          <button type="button" class="ghost" id="sbAll2">All: 2</button>
          <button type="button" class="ghost" id="sbAll3">All: 3</button>
          <button type="button" class="ghost" id="sbClearAll">🗑️ Clear All</button>
        </div>
      </div>
      <div id="sbCopiesList" class="row"></div>
    </div>

    <div class="subbox row" style="justify-content:center;">
      <select id="sbOrient">
        <option value="portrait" selected>📄 A4 Portrait (Cut-Ready)</option>
        <option value="landscape">📃 A4 Landscape</option>
      </select>
      <button type="button" id="sbPrintBtn">🖨️ Print / Save PDF</button>
      <button type="button" id="sbExcelBtn" class="secondary">📊 Download Excel (.xlsx)</button>
    </div>

    <div id="sbPreviewArea"></div>
  `;

  const setErr = (m) => { container.querySelector("#sbErr").textContent = m || ""; if (m) container.querySelector("#sbOk").textContent = ""; };
  const setOk = (m) => { container.querySelector("#sbOk").textContent = m || ""; if (m) container.querySelector("#sbErr").textContent = ""; };

  function setStatus(mode) {
    const badge = container.querySelector("#sbStatusBadge");
    if (mode === "SAVED") { badge.className = "badge badge-base"; badge.textContent = "✅ Saved in RTDB"; }
    else if (mode === "DRAFT") { badge.className = "badge badge-ov"; badge.textContent = "⚠️ Rough / Unsaved"; }
    else { badge.className = "badge badge-base"; badge.textContent = "No Plan"; }
  }

  function roomCount(roomName) {
    const target = String(roomName || "").trim().toLowerCase();
    const set = new Set(records.filter((r) => String(r.room || "").trim().toLowerCase() === target).map((r) => seatPairKey(r.roll, r.code)));
    return set.size;
  }

  function codeMetaMap() {
    const map = {};
    pendingStudents.forEach((st) => {
      const c = normCode(st.code);
      if (!c) return;
      if (!map[c]) map[c] = { code: c, count: 0, course: st.course, sem: st.sem, subject: st.subject };
      map[c].count += 1;
    });
    return map;
  }

  function activeOrder(meta) {
    const avail = Object.keys(meta).filter((c) => meta[c].count > 0);
    const out = [];
    customCodeOrder.forEach((c) => { const k = normCode(c); if (meta[k]?.count > 0 && !out.includes(k)) out.push(k); });
    avail.forEach((c) => { if (!out.includes(c)) out.push(c); });
    return out;
  }

  function rebuildPending(keepCustom) {
    const seated = new Set(records.map((r) => seatPairKey(r.roll, r.code)));
    const items = dayStudents
      .map((st, origIdx) => ({ st, origIdx }))
      .filter(({ st }) => !seated.has(seatPairKey(st.roll, st.code)));

    if (keepCustom && customOrderActive && customCodeOrder.length) {
      const prio = {};
      customCodeOrder.forEach((c, i) => { prio[normCode(c)] = i; });
      items.sort((a, b) => (prio[normCode(a.st.code)] ?? 999999) - (prio[normCode(b.st.code)] ?? 999999) || a.origIdx - b.origIdx);
    }
    pendingStudents = items.map((x) => ({ ...x.st }));
  }

  function renderCodeOrder() {
    const box = container.querySelector("#sbCodeOrderBox");
    const listEl = container.querySelector("#sbCodeOrderList");
    const meta = codeMetaMap();
    const order = activeOrder(meta);
    if (!order.length) { box.classList.add("hidden"); return; }
    box.classList.remove("hidden");
    container.querySelector("#sbOrderBadge").textContent = customOrderActive ? "Custom Order" : "Default Order";
    container.querySelector("#sbOrderBadge").className = customOrderActive ? "badge badge-ov" : "badge badge-base";

    listEl.innerHTML = order.map((c, idx) => `
      <div class="subbox" style="margin:0;min-width:230px;">
        <div><b>QPID ${escHtml(c)}</b> <span class="badge badge-base">${meta[c].count} Left</span></div>
        <div class="small" style="color:#64748b;">${escHtml(meta[c].subject || meta[c].course || "-")}</div>
        <div class="row" style="margin-top:6px;">
          <select data-pos="${escHtml(c)}" ${isLocked ? "disabled" : ""}>
            ${order.map((_, p) => `<option value="${p}" ${p === idx ? "selected" : ""}>#${p + 1}</option>`).join("")}
          </select>
          <button type="button" class="ghost" data-move="${escHtml(c)}" data-d="-1" ${isLocked || idx === 0 ? "disabled" : ""}>▲</button>
          <button type="button" class="ghost" data-move="${escHtml(c)}" data-d="1" ${isLocked || idx === order.length - 1 ? "disabled" : ""}>▼</button>
        </div>
      </div>
    `).join("");

    container.querySelector("#sbCodeQueue").textContent =
      "Next Queue: " + order.map((c, i) => `${i + 1}) ${c} (${meta[c].count})`).join(" → ");

    listEl.querySelectorAll("[data-move]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const cur = activeOrder(codeMetaMap());
        const i = cur.indexOf(btn.dataset.move);
        const j = i + Number(btn.dataset.d);
        if (i < 0 || j < 0 || j >= cur.length) return;
        [cur[i], cur[j]] = [cur[j], cur[i]];
        customCodeOrder = cur;
        customOrderActive = true;
        rebuildPending(true);
        renderCodeOrder();
        renderCounters();
      })
    );
    listEl.querySelectorAll("[data-pos]").forEach((sel) =>
      sel.addEventListener("change", () => {
        const cur = activeOrder(codeMetaMap());
        const i = cur.indexOf(sel.dataset.pos);
        const j = Number(sel.value);
        if (i < 0 || Number.isNaN(j)) return;
        cur.splice(i, 1);
        cur.splice(j, 0, sel.dataset.pos);
        customCodeOrder = cur;
        customOrderActive = true;
        rebuildPending(true);
        renderCodeOrder();
        renderCounters();
      })
    );
  }

  function renderCounters() {
    container.querySelector("#sbLoadedText").innerHTML = `<b>Total Loaded: ${dayStudents.length}</b>`;
    container.querySelector("#sbRemainingText").innerHTML = `<b>Remaining to Allocate: ${pendingStudents.length}</b>`;
  }

  function buildRoomSheet(rName, seatMatrix, summary, rowCaps) {
    const effCaps = computeEffectiveRowCaps(rowCaps, seatMatrix);
    const numRows = effCaps.length || 4;
    const maxBenches = Math.max(...effCaps, 1);
    const college = (window.mduPortal?.getProfile()?.collegeName || username).toUpperCase();
    const centre = window.mduPortal?.getProfile()?.centreCode || "";
    const total = Object.values(summary).reduce((a, p) => a + (Number(p.count) || 0), 0);

    const sumHtml = Object.values(summary)
      .sort((a, b) => String(a.code || "").localeCompare(String(b.code || "")))
      .map(
        (p) =>
          `<div style="margin:2px 0;"><b>${escHtml(p.course || "-")}</b> (Sem ${escHtml(p.sem || "-")}) &bull; <b>${escHtml(p.code)} (${p.count})</b>${p.subject ? ` - ${escHtml(p.subject)}` : ""}</div>`
      )
      .join("");

    const bodyRows = Array.from({ length: maxBenches }, (_, bIdx) => `
      <tr>${effCaps.map((cap, rIdx) => {
        const st = seatMatrix[rIdx]?.[bIdx];
        const cell = st ? `<b>${escHtml(st.roll)}</b> <span>(${escHtml(st.code)})</span>` : "-";
        return `<td style="border-right:${rIdx < numRows - 1 ? "1px solid #999" : "none"};color:${st ? "#000" : "#999"};padding:2px 3px;">${cell}</td>`;
      }).join("")}</tr>
    `).join("");

    return `
      <div class="seating-sheet" style="border:1.8px solid #000;padding:8px 12px;margin:0 auto 12px auto;background:#fff;page-break-inside:avoid;box-sizing:border-box;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;border-bottom:1.5px solid #000;padding-bottom:4px;margin-bottom:5px;font-size:12px;">
          <b>${escHtml(rName)} | Total Strength: ${total}</b>
          <b>${escHtml(college)} (${escHtml(centre)})</b>
          <b>${escHtml(fmtDate(activeDate))} (${escHtml(activeShift)})</b>
        </div>
        <div style="font-size:11px;line-height:1.35;border-bottom:1px solid #666;padding-bottom:4px;margin-bottom:6px;color:#000;">
          ${sumHtml}
        </div>
        <table style="margin:0;width:100%;border-collapse:collapse;table-layout:fixed;text-align:center;font-size:11px;">
          <thead><tr>${effCaps.map((_, i) => `<th style="border:1px solid #000;padding:3px;background:#f0f0f0;">Row ${i + 1} (Roll - Code)</th>`).join("")}</tr></thead>
          <tbody>${bodyRows}</tbody>
        </table>
      </div>
    `;
  }

  function rebuildSheets() {
    const byRoom = {};
    records.forEach((r) => { (byRoom[r.room] ||= []).push(r); });
    const defaultCopies = Number(container.querySelector("#sbCopies").value) || 2;
    roomHtmlMap = {};

    const stLookup = {};
    dayStudents.forEach((s) => {
      stLookup[seatPairKey(s.roll, s.code)] = s;
    });

    Object.entries(byRoom).forEach(([rName, list]) => {
      const summary = {};
      const matrix = {};
      list.forEach((st) => {
        const fallback = stLookup[seatPairKey(st.roll, st.code)] || {};
        const course = st.course || fallback.course || "-";
        const sem = st.sem || fallback.sem || "-";
        const subject = st.subject || fallback.subject || "";
        const code = normCode(st.code);

        const k = `${course}_${sem}_${code}`;
        if (!summary[k]) {
          summary[k] = { course, sem, subject, code, count: 0 };
        }
        summary[k].count += 1;
        (matrix[(Number(st.row) || 1) - 1] ||= {})[(Number(st.bench) || 1) - 1] = {
          roll: st.roll,
          code
        };
      });
      const cfg = configuredRooms.find((r) => r.name === rName);
      roomHtmlMap[rName] = buildRoomSheet(rName, matrix, summary, cfg?.rows || [7, 7, 7, 7]);
      if (!roomCopiesMap[rName]) roomCopiesMap[rName] = defaultCopies;
    });

    container.querySelector("#sbPreviewArea").innerHTML = Object.values(roomHtmlMap).join("");
    renderCopiesPanel();
  }

  function renderCopiesPanel() {
    const box = container.querySelector("#sbCopiesBox");
    const listEl = container.querySelector("#sbCopiesList");
    const names = Object.keys(roomHtmlMap);
    if (!names.length) { box.classList.add("hidden"); return; }
    box.classList.remove("hidden");

    let slips = 0;
    listEl.innerHTML = names.map((rName) => {
      const c = Number(roomCopiesMap[rName]) || 2;
      slips += c;
      return `
        <div class="subbox row" style="margin:0;">
          <b>${escHtml(rName)}</b> <span class="badge badge-base">${roomCount(rName)}</span>
          <select data-copy-room="${escHtml(rName)}">
            ${[1, 2, 3, 4, 5].map((n) => `<option value="${n}" ${c === n ? "selected" : ""}>${n} ${n === 1 ? "Copy" : "Copies"}</option>`).join("")}
          </select>
          <button type="button" class="ghost" data-rm-room="${escHtml(rName)}" ${isLocked ? "disabled" : ""}>×</button>
        </div>
      `;
    }).join("");
    container.querySelector("#sbSlipsBadge").textContent = `${slips} Slips (~${Math.ceil(slips / 3)} A4)`;

    listEl.querySelectorAll("[data-copy-room]").forEach((sel) =>
      sel.addEventListener("change", () => { roomCopiesMap[sel.dataset.copyRoom] = Number(sel.value) || 1; renderCopiesPanel(); })
    );
    listEl.querySelectorAll("[data-rm-room]").forEach((btn) =>
      btn.addEventListener("click", () => {
        if (isLocked) return setErr("Seating module is locked.");
        const rName = btn.dataset.rmRoom;
        records = records.filter((r) => r.room !== rName);
        delete roomCopiesMap[rName];
        delete roomHtmlMap[rName];
        rebuildPending(customOrderActive);
        rebuildSheets();
        renderCodeOrder();
        renderCounters();
        setStatus("DRAFT");
      })
    );
  }

  function renderRoomDropdown() {
    const sel = container.querySelector("#sbRoom");
    const prev = sel.value;
    sel.innerHTML = configuredRooms.length
      ? configuredRooms.map((r) => `<option value="${escHtml(r.name)}">${escHtml(r.name)} (${r.capacity} seats${r.isOverride ? " • Shift OV" : ""})</option>`).join("")
      : `<option value="">No rooms configured</option>`;
    if (configuredRooms.some((r) => r.name === prev)) sel.value = prev;
    const room = configuredRooms.find((r) => r.name === sel.value);
    container.querySelector("#sbRoomPreview").innerHTML = room
      ? `Room: <b>${escHtml(room.name)}</b> | Cap: <b>${room.capacity}</b> | Rows: <b>[${room.rows.join(", ")}]</b>`
      : "Configure rooms in Master Control Panel.";
  }

  async function loadFrameData() {
    setErr("");
    const fk = `${activeDate}_${activeShift}`;
    const isNewFrame = fk !== orderFrameKey;
    if (isNewFrame) { orderFrameKey = fk; customOrderActive = false; customCodeOrder = []; }

    const [rooms, dayData] = await Promise.all([
      loadEffectiveRoomsForFrame(activeDate, activeShift),
      loadExamDayStudents(activeDate, activeShift)
    ]);
    if (destroyed) return;

    configuredRooms = rooms;
    dayStudents = dayData.students || [];
    onCounts?.({ students: dayStudents.length });
    renderRoomDropdown();

    if (unsubSeating) unsubSeating();
    if (unsubLocks) unsubLocks();

    unsubSeating = subscribeSeatingFrame(activeDate, activeShift, (payload) => {
      if (destroyed) return;
      records = payload.records || [];
      roomCopiesMap = payload.roomCopiesMap || {};
      rebuildPending(!isNewFrame && customOrderActive);
      rebuildSheets();
      renderCodeOrder();
      renderCounters();
      setStatus(records.length ? "SAVED" : "EMPTY");
    });

    unsubLocks = subscribeFrameLocks(activeDate, activeShift, (locks) => {
      if (destroyed) return;
      isLocked = Boolean(locks?.seating?.locked);
      const btn = container.querySelector("#sbLockBtn");
      btn.className = isLocked ? "secondary" : "warn";
      btn.textContent = isLocked ? "🔒 Unlock Module" : "🔓 Lock Module";
      container.querySelector("#sbSaveBtn").disabled = isLocked;
      container.querySelector("#sbAddRoomBtn").disabled = isLocked;
      renderCodeOrder();
      renderCopiesPanel();
    });
  }

  container.querySelector("#sbRoom").addEventListener("change", renderRoomDropdown);

  container.querySelector("#sbAddRoomBtn").addEventListener("click", () => {
    if (isLocked) return setErr("Seating module is locked.");
    if (!pendingStudents.length) return setErr("No remaining students to allocate.");
    const rName = container.querySelector("#sbRoom").value;
    if (roomHtmlMap[rName]) return setErr(`Room "${rName}" already in rough plan.`);
    const room = configuredRooms.find((r) => r.name === rName);
    if (!room) return setErr("Select a valid room.");

    const copies = Number(container.querySelector("#sbCopies").value) || 2;
    const allocated = pendingStudents.splice(0, room.capacity);
    let cursor = 0;
    room.rows.forEach((cap, rIdx) => {
      for (let bIdx = 0; bIdx < cap && cursor < allocated.length; bIdx++, cursor++) {
        const st = allocated[cursor];
        records.push({
          roll: st.roll, code: st.code, course: st.course, sem: st.sem, subject: st.subject,
          room: rName, row: rIdx + 1, bench: bIdx + 1
        });
      }
    });
    roomCopiesMap[rName] = copies;
    rebuildSheets();
    renderCodeOrder();
    renderCounters();
    setStatus("DRAFT");
    setOk(`Added ${rName} (${allocated.length} seats).`);
  });

  container.querySelector("#sbSaveBtn").addEventListener("click", async () => {
    if (isLocked) return setErr("Seating module is locked.");
    try {
      await saveSeatingFrame(activeDate, activeShift, records, roomCopiesMap, username);
      setStatus(records.length ? "SAVED" : "EMPTY");
      setOk("Seating plan saved to Firebase RTDB.");
    } catch (e) { setErr(e.message); }
  });

  container.querySelector("#sbLockBtn").addEventListener("click", async () => {
    try {
      await saveFrameModuleLock(activeDate, activeShift, "seating", !isLocked, username);
      setOk(`Seating ${!isLocked ? "locked" : "unlocked"}.`);
    } catch (e) { setErr(e.message); }
  });

  container.querySelector("#sbResetOrderBtn").addEventListener("click", () => {
    if (isLocked) return setErr("Seating module is locked.");
    customOrderActive = false;
    customCodeOrder = [];
    rebuildPending(false);
    renderCodeOrder();
    renderCounters();
  });

  container.querySelector("#sbAll2").addEventListener("click", () => { Object.keys(roomHtmlMap).forEach((k) => (roomCopiesMap[k] = 2)); renderCopiesPanel(); });
  container.querySelector("#sbAll3").addEventListener("click", () => { Object.keys(roomHtmlMap).forEach((k) => (roomCopiesMap[k] = 3)); renderCopiesPanel(); });
  container.querySelector("#sbClearAll").addEventListener("click", async () => {
    if (isLocked) return setErr("Seating module is locked.");
    if (!confirm("Clear seating plan for this Date & Shift?")) return;
    await clearSeatingFrame(activeDate, activeShift);
    records = []; roomCopiesMap = {}; roomHtmlMap = {};
    rebuildPending(false); rebuildSheets(); renderCodeOrder(); renderCounters(); setStatus("EMPTY");
  });

  container.querySelector("#sbPrintBtn").addEventListener("click", () => {
    const names = Object.keys(roomHtmlMap);
    if (!names.length) return setErr("Generate rooms first.");
    const orient = container.querySelector("#sbOrient").value;
    const slips = [];
    names.forEach((rName) => {
      const n = Number(roomCopiesMap[rName]) || 1;
      for (let i = 0; i < n; i++) slips.push(roomHtmlMap[rName]);
    });
    const w = window.open("", "_blank");
    w.document.write(`<!DOCTYPE html><html><head><title>Seating Plan</title><style>
      @page { size: A4 ${orient}; margin: 10mm 12mm; }
      * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
      body { font-family: Arial, sans-serif; color: #000; margin: 0; padding: 4mm 6mm; background: #fff; }
      table { width: 100%; border-collapse: collapse; font-size: 11px; }
      th, td { border: 1px solid #000; padding: 3px; }
      .cut { text-align: center; font-size: 11px; color: #555; margin: 8px 0; letter-spacing: 2px; }
    </style></head><body>${slips.join('<div class="cut">✂ - - - - - - - - - - - - - - - - - - - - - - - -</div>')}<script>setTimeout(()=>window.print(),250)<\/script></body></html>`);
    w.document.close();
  });

  container.querySelector("#sbExcelBtn").addEventListener("click", () => {
    if (!records.length) return setErr("No seating records to export.");
    if (typeof XLSX === "undefined") return setErr("SheetJS (XLSX) not loaded.");
    const wb = XLSX.utils.book_new();
    const byRoom = {};
    records.forEach((r) => (byRoom[r.room] ||= []).push(r));
    Object.entries(byRoom).forEach(([rName, list]) => {
      const aoa = [
        [`${rName} | ${fmtDate(activeDate)} (${activeShift}) | Total: ${list.length}`],
        ["Roll No", "Paper Code", "Course", "Sem", "Subject", "Row", "Bench"],
        ...list.map((x) => [x.roll, x.code, x.course, x.sem, x.subject, x.row, x.bench])
      ];
      const ws = XLSX.utils.aoa_to_sheet(aoa);
      XLSX.utils.book_append_sheet(wb, ws, String(rName).slice(0, 31));
    });
    XLSX.writeFile(wb, `Seating_Plan_${activeDate}_${activeShift}.xlsx`);
  });

  if (window.mduPortal?.onFrameChange) {
    unsubFrame = window.mduPortal.onFrameChange((next) => {
      activeDate = next.date;
      activeShift = next.shift;
      loadFrameData();
    });
  }

  loadFrameData();

  return () => {
    destroyed = true;
    unsubSeating?.();
    unsubLocks?.();
    unsubFrame?.();
  };
}
