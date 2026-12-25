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
  subscribeStaff,
  saveStaff,
  deleteStaff,
  subscribeSchedule,
  saveScheduleItem,
  deleteScheduleItem,
  subscribeFrameLocks,
  saveFrameModuleLock,
  subscribeFrameCodeLocks,
  saveFrameCodeLock,
  getStudentsPreview
} from "../services/master-control.service.js";
import { getMyCentreCode, saveCenterRecord } from "../services/center-db.service.js";
import { rtdb } from "../config/firebase-config.js";
import { ref, remove } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

function esc(v) {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function normalizeDateParts(raw) {
  if (raw === null || raw === undefined || raw === "") return { iso: "", display: "-" };
  if (typeof raw === "object") {
    if (typeof raw.toDate === "function") return normalizeDateParts(raw.toDate());
    if (raw.seconds) return normalizeDateParts(new Date(raw.seconds * 1000));
  }
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    const iso = raw.toISOString().slice(0, 10);
    const [y, m, d] = iso.split("-");
    return { iso, display: `${d}-${m}-${y}` };
  }
  if (typeof raw === "number" && raw > 20000 && raw < 100000) {
    const dt = new Date(Math.round((raw - 25569) * 86400 * 1000));
    return normalizeDateParts(dt);
  }
  const s = String(raw).trim();
  const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    return { iso: `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`, display: `${isoMatch[3]}-${isoMatch[2]}-${isoMatch[1]}` };
  }
  const dmyMatch = s.match(/^(\d{2})[-\/](\d{2})[-\/](\d{4})/);
  if (dmyMatch) {
    return { iso: `${dmyMatch[3]}-${dmyMatch[2]}-${dmyMatch[1]}`, display: `${dmyMatch[1]}-${dmyMatch[2]}-${dmyMatch[3]}` };
  }
  const parsed = new Date(s);
  if (!Number.isNaN(parsed.getTime())) {
    const iso = parsed.toISOString().slice(0, 10);
    const [y, m, d] = iso.split("-");
    return { iso, display: `${d}-${m}-${y}` };
  }
  return { iso: s.slice(0, 10), display: s || "-" };
}

const DESIGNATIONS = [
  "Chief Superintendent",
  "Center Superintendent",
  "Deputy Superintendent",
  "Chief Clerk",
  "Asstt.",
  "Clerk",
  "Daftari",
  "Waterman",
  "Sweeper",
  "Chowkidar"
];

const LOCK_MODULES = [
  ["seating", "Seating"],
  ["memo", "Memo"],
  ["duty", "Duty"],
  ["attendance", "Attendance"],
  ["billing", "Billing"]
];

export function mountMasterControl(container, { username, frame, onFrameChange, onCounts }) {
  let activeDate = frame?.date || new Date().toISOString().slice(0, 10);
  let activeShift = frame?.shift || "Morning";

  let masterRooms = [];
  let shiftOverrides = {};
  let staffList = [];
  let schList = [];
  let frameLocks = {};
  let codeLocks = {};

  let unsubRooms = null;
  let unsubOverrides = null;
  let unsubStaff = null;
  let unsubSch = null;
  let unsubLocks = null;
  let unsubCodeLocks = null;

  container.innerHTML = `
    <div class="subtabs">
      <button type="button" class="subtab active" data-sub="rooms">Rooms & Shift Layout</button>
      <button type="button" class="subtab" data-sub="staff">Staff & Ben ID</button>
      <button type="button" class="subtab" data-sub="schedule">Exam Schedule</button>
      <button type="button" class="subtab" data-sub="locks">Frame & Code Locks</button>
      <button type="button" class="subtab" data-sub="students">Students</button>
    </div>

    <div id="mcMsg" class="ok"></div>
    <div id="mcErr" class="err"></div>

    <!-- ROOMS -->
    <div class="subpane" data-pane="rooms">
      <div class="subbox">
        <div class="row">
          <strong class="small">Override Frame:</strong>
          <span class="badge badge-base" id="mcFrameLabel">${esc(activeDate)} (${esc(activeShift)})</span>
          <select id="mcOvRoom"><option value="">Pick Room for Override</option></select>
          <button type="button" id="mcResetOvBtn" class="warn">Reset Shift Override</button>
        </div>
      </div>

      <form id="mcRoomForm" class="subbox">
        <input id="mcRoomId" type="hidden" />
        <div class="row" style="margin-bottom:8px;">
          <input id="mcRoomName" placeholder="Room Identifier (e.g. 13)" required style="min-width:180px;" />
          <label class="small fw-bold">Rows:
            <input id="mcRowsCount" type="number" min="1" max="12" value="4" style="width:72px;" />
          </label>
          <button type="submit">Save Master Room</button>
          <button type="button" id="mcSaveShiftBtn" class="secondary">Save for Date & Shift</button>
          <button type="button" id="mcClearRoomBtn" class="ghost">Clear</button>
        </div>
        <div id="mcRowInputs" class="row"></div>
      </form>

      <div id="mcRoomsList"></div>
    </div>

    <!-- STAFF -->
    <div class="subpane hidden" data-pane="staff">
      <form id="mcStaffForm" class="row" style="margin-bottom:8px;">
        <input id="mcStaffId" type="hidden" />
        <input id="mcStaffName" placeholder="Staff Member Name" required style="min-width:210px;" />
        <select id="mcStaffDesig">
          ${DESIGNATIONS.map((d) => `<option value="${esc(d)}">${esc(d)}</option>`).join("")}
        </select>
        <input id="mcStaffBen" placeholder="Ben ID (BEN...)" style="width:150px;" />
        <button type="submit" id="mcStaffSubmitBtn">Add Staff</button>
        <button type="button" id="mcClearStaffBtn" class="ghost">Clear</button>
      </form>
      <div id="mcStaffList"></div>
    </div>

    <!-- SCHEDULE -->
    <div class="subpane hidden" data-pane="schedule">
      <form id="mcSchForm" class="row" style="margin-bottom:8px;">
        <input id="mcSchId" type="hidden" />
        <input id="mcSchCode" placeholder="Paper Code / QPID" required style="width:150px;" />
        <input id="mcSchDate" type="date" value="${esc(activeDate)}" required />
        <select id="mcSchShift">
          <option value="Morning">Morning</option>
          <option value="Evening">Evening</option>
        </select>
        <input id="mcSchClass" placeholder="Course / Class" style="width:150px;" />
        <input id="mcSchSub" placeholder="Subject" style="min-width:180px;" />
        <button type="submit">Save / Update</button>
        <button type="button" id="mcClearSchBtn" class="ghost">Clear</button>
      </form>
      <div id="mcSchTable"></div>
    </div>

    <!-- LOCKS -->
    <div class="subpane hidden" data-pane="locks">
      <div class="subbox">
        <strong style="display:block;margin-bottom:8px;">Module Locks — <span id="mcLockFrameText">${esc(activeDate)} (${esc(activeShift)})</span></strong>
        <div id="mcModLocks" class="row"></div>
      </div>
      <form id="mcCodeLockForm" class="row" style="margin-bottom:8px;">
        <input id="mcLockCode" placeholder="Paper Code" required style="width:140px;" />
        <select id="mcLockVal">
          <option value="1">Lock</option>
          <option value="0">Unlock</option>
        </select>
        <button type="submit">Save Code Lock</button>
      </form>
      <div id="mcCodeLocksTable"></div>
    </div>

    <!-- STUDENTS -->
    <div class="subpane hidden" data-pane="students">
      <div id="mcStudentsBox"><small>Open tab to load preview...</small></div>
    </div>
  `;

  const msgEl = container.querySelector("#mcMsg");
  const errEl = container.querySelector("#mcErr");
  const showOk = (t) => { msgEl.textContent = t; errEl.textContent = ""; };
  const showErr = (e) => { errEl.textContent = e?.message || String(e); msgEl.textContent = ""; };

  function pushCounts() {
    onCounts?.({
      rooms: masterRooms.length,
      staff: staffList.length,
      schedule: schList.length
    });
  }

  const rowsCountEl = container.querySelector("#mcRowsCount");
  const rowInputsEl = container.querySelector("#mcRowInputs");

  function renderRowInputs(existing = [7, 7, 7, 7]) {
    const count = Math.max(1, Math.min(12, Number(rowsCountEl.value) || existing.length || 4));
    rowsCountEl.value = count;
    rowInputsEl.innerHTML = Array.from({ length: count }, (_, i) => {
      const val = existing[i] !== undefined ? existing[i] : 7;
      return `<label class="small fw-bold">R${i + 1}:
        <input type="number" min="0" class="mc-row-cap" value="${esc(val)}" style="width:68px;" />
      </label>`;
    }).join("");
  }

  function readRowInputs() {
    return Array.from(rowInputsEl.querySelectorAll(".mc-row-cap")).map((el) => Math.max(0, Number(el.value) || 0));
  }

  rowsCountEl.addEventListener("change", () => renderRowInputs(readRowInputs()));
  renderRowInputs([7, 7, 7, 7]);

  container.querySelectorAll(".subtab").forEach((btn) => {
    btn.addEventListener("click", async () => {
      container.querySelectorAll(".subtab").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const sub = btn.dataset.sub;
      container.querySelectorAll(".subpane").forEach((p) => p.classList.toggle("hidden", p.dataset.pane !== sub));
      if (sub === "students") {
        try {
          const { total, sample } = await getStudentsPreview(30);
          onCounts?.({ students: total });
          const box = container.querySelector("#mcStudentsBox");
          if (!sample.length) { box.innerHTML = "<small>No students.</small>"; return; }
          const cols = Object.keys(sample[0]).filter((k) => k !== "id").slice(0, 6);
          box.innerHTML = `<small>Showing ${sample.length} of <b>${total}</b></small>
            <table><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>
            <tbody>${sample.map((r) => `<tr>${cols.map((c) => `<td>${esc(r[c])}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
        } catch (e) { showErr(e); }
      }
    });
  });

  const ovRoomEl = container.querySelector("#mcOvRoom");

  function fillRoom(roomId) {
    const base = masterRooms.find((r) => r.id === roomId);
    if (!base) return;
    const ov = shiftOverrides[roomId];
    const rows = ov ? normalizeRows(ov.Row ?? ov.rows ?? base.rows) : base.rows;
    container.querySelector("#mcRoomId").value = base.id;
    container.querySelector("#mcRoomName").value = base.roomName;
    rowsCountEl.value = rows.length || 4;
    renderRowInputs(rows);
    ovRoomEl.value = base.id;
  }

  function renderRooms() {
    pushCounts();
    const curPick = ovRoomEl.value;
    ovRoomEl.innerHTML = `<option value="">Pick Room for Override</option>` +
      masterRooms.map((r) => `<option value="${esc(r.id)}">${esc(r.roomName)}</option>`).join("");
    if (masterRooms.some((r) => r.id === curPick)) ovRoomEl.value = curPick;

    const listEl = container.querySelector("#mcRoomsList");
    if (!masterRooms.length) { listEl.innerHTML = "<small>No rooms configured.</small>"; return; }

    listEl.innerHTML = `<table><thead><tr><th>Room</th><th>Base Cap</th><th>Base Rows</th><th>Shift Cap</th><th>Shift Rows</th><th>Status</th><th>Actions</th></tr></thead><tbody>${
      masterRooms.map((b, i) => {
        const ov = shiftOverrides[b.id];
        const er = ov ? normalizeRows(ov.Row ?? ov.rows ?? b.rows) : b.rows;
        const ec = ov ? Number(ov.Capacity ?? ov.capacity ?? rowsCapacity(er)) : b.capacity;
        return `<tr>
          <td><b>${esc(b.roomName)}</b></td>
          <td>${esc(b.capacity)}</td>
          <td>${esc(JSON.stringify(b.rows))}</td>
          <td><b>${esc(ec)}</b></td>
          <td>${esc(JSON.stringify(er))}</td>
          <td>${ov ? '<span class="badge badge-ov">Override</span>' : '<span class="badge badge-base">Master</span>'}</td>
          <td>
            <button type="button" class="ghost" data-move="${i}" data-dir="-1">▲</button>
            <button type="button" class="ghost" data-move="${i}" data-dir="1">▼</button>
            <button type="button" class="ghost" data-edit-room="${esc(b.id)}">Edit</button>
            <button type="button" class="ghost" data-del-room="${esc(b.id)}">Del</button>
          </td>
        </tr>`;
      }).join("")
    }</tbody></table>`;

    listEl.querySelectorAll("[data-edit-room]").forEach((btn) =>
      btn.addEventListener("click", () => fillRoom(btn.dataset.editRoom))
    );
    listEl.querySelectorAll("[data-del-room]").forEach((btn) =>
      btn.addEventListener("click", async () => {
        if (!confirm("Delete room?")) return;
        try {
          const code = await getMyCentreCode();
          await remove(ref(rtdb, `centers/${code}/rooms/${btn.dataset.delRoom}`));
          showOk("Room deleted.");
        } catch (e) { showErr(e); }
      })
    );
    listEl.querySelectorAll("[data-move]").forEach((btn) =>
      btn.addEventListener("click", async () => {
        const idx = Number(btn.dataset.move);
        const dir = Number(btn.dataset.dir);
        const target = idx + dir;
        if (target < 0 || target >= masterRooms.length) return;
        const copy = masterRooms.slice();
        [copy[idx], copy[target]] = [copy[target], copy[idx]];
        try {
          for (let k = 0; k < copy.length; k++) {
            const r = copy[k];
            await saveCenterRecord("rooms", r.id, {
              Username: username,
              "Room Name": r.roomName,
              Capacity: r.capacity,
              Row: JSON.stringify(r.rows),
              Order: k + 1
            });
          }
          showOk("Room order updated.");
        } catch (e) { showErr(e); }
      })
    );
  }

  ovRoomEl.addEventListener("change", () => ovRoomEl.value && fillRoom(ovRoomEl.value));
  container.querySelector("#mcClearRoomBtn").addEventListener("click", () => {
    container.querySelector("#mcRoomForm").reset();
    container.querySelector("#mcRoomId").value = "";
    renderRowInputs([7, 7, 7, 7]);
  });
  container.querySelector("#mcRoomForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const rows = readRowInputs();
    const cap = rowsCapacity(rows);
    try {
      await saveMasterRoom({
        id: container.querySelector("#mcRoomId").value,
        roomName: container.querySelector("#mcRoomName").value,
        capacity: cap,
        rows,
        username
      });
      showOk("Master room saved.");
    } catch (err) { showErr(err); }
  });
  container.querySelector("#mcSaveShiftBtn").addEventListener("click", async () => {
    const rows = readRowInputs();
    const cap = rowsCapacity(rows);
    try {
      await saveShiftRoomOverride({
        date: activeDate,
        shift: activeShift,
        roomId: container.querySelector("#mcRoomId").value || ovRoomEl.value,
        capacity: cap,
        rows,
        username
      });
      showOk(`Override saved for ${activeDate} (${activeShift}).`);
    } catch (err) { showErr(err); }
  });
  container.querySelector("#mcResetOvBtn").addEventListener("click", async () => {
    try {
      const id = container.querySelector("#mcRoomId").value || ovRoomEl.value;
      if (!id) throw new Error("Select a room first");
      await resetShiftRoomOverride(activeDate, activeShift, id);
      fillRoom(id);
      showOk("Shift override reset.");
    } catch (err) { showErr(err); }
  });

  function renderStaff() {
    pushCounts();
    const listEl = container.querySelector("#mcStaffList");
    if (!staffList.length) { listEl.innerHTML = "<small>No staff added.</small>"; return; }
    listEl.innerHTML = `<table><thead><tr><th>Name</th><th>Designation</th><th>Beneficiary ID</th><th>Actions</th></tr></thead><tbody>${
      staffList.map((s) => {
        const ben = s["Beneficiary ID"] ?? s.beneficiaryId ?? "";
        return `<tr>
          <td><b>${esc(s.Name ?? s.name)}</b></td>
          <td>${esc(s.Designation ?? s.designation)}</td>
          <td>${ben ? `<span class="badge badge-base">${esc(ben)}</span>` : "-"}</td>
          <td>
            <button type="button" class="ghost" data-es="${esc(s.id)}">Edit</button>
            <button type="button" class="ghost" data-ds="${esc(s.id)}">Del</button>
          </td>
        </tr>`;
      }).join("")
    }</tbody></table>`;

    listEl.querySelectorAll("[data-es]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const s = staffList.find((x) => x.id === btn.dataset.es);
        if (!s) return;
        container.querySelector("#mcStaffId").value = s.id;
        container.querySelector("#mcStaffName").value = s.Name ?? s.name ?? "";
        container.querySelector("#mcStaffDesig").value = s.Designation ?? s.designation ?? "Asstt.";
        container.querySelector("#mcStaffBen").value = s["Beneficiary ID"] ?? s.beneficiaryId ?? "";
        container.querySelector("#mcStaffSubmitBtn").textContent = "Update Staff";
      })
    );
    listEl.querySelectorAll("[data-ds]").forEach((btn) =>
      btn.addEventListener("click", async () => {
        if (!confirm("Delete staff?")) return;
        try { await deleteStaff(btn.dataset.ds); showOk("Staff deleted."); } catch (e) { showErr(e); }
      })
    );
  }
  container.querySelector("#mcClearStaffBtn").addEventListener("click", () => {
    container.querySelector("#mcStaffForm").reset();
    container.querySelector("#mcStaffId").value = "";
    container.querySelector("#mcStaffSubmitBtn").textContent = "Add Staff";
  });
  container.querySelector("#mcStaffForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await saveStaff({
        id: container.querySelector("#mcStaffId").value,
        name: container.querySelector("#mcStaffName").value,
        designation: container.querySelector("#mcStaffDesig").value,
        beneficiaryId: container.querySelector("#mcStaffBen").value,
        username
      });
      container.querySelector("#mcStaffForm").reset();
      container.querySelector("#mcStaffId").value = "";
      container.querySelector("#mcStaffSubmitBtn").textContent = "Add Staff";
      showOk("Staff saved.");
    } catch (err) { showErr(err); }
  });

  function renderSchedule() {
    pushCounts();
    const el = container.querySelector("#mcSchTable");
    if (!schList.length) { el.innerHTML = "<small>No schedule rows.</small>"; return; }
    el.innerHTML = `<table><thead><tr><th>Code</th><th>Date</th><th>Shift</th><th>Class</th><th>Subject</th><th>Actions</th></tr></thead><tbody>${
      schList.map((s) => {
        const rawDate = s["Exam Date"] ?? s.Date ?? s.date ?? s.examDate ?? "";
        const dt = normalizeDateParts(rawDate);
        const cls = s.Class ?? s.className ?? s.Course ?? s.course ?? "-";
        const sub = s.Subject ?? s.subject ?? s["Subject Name"] ?? "-";
        return `<tr>
          <td><b>${esc(s["Paper Code"] ?? s.paperCode ?? s.code ?? "")}</b></td>
          <td>${esc(dt.display)}</td>
          <td>${esc(s.Shift ?? s.shift ?? "")}</td>
          <td>${esc(cls)}</td>
          <td>${esc(sub)}</td>
          <td>
            <button type="button" class="ghost" data-esch="${esc(s.id)}">Edit</button>
            <button type="button" class="ghost" data-dsch="${esc(s.id)}">Del</button>
          </td>
        </tr>`;
      }).join("")
    }</tbody></table>`;

    el.querySelectorAll("[data-esch]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const s = schList.find((x) => x.id === btn.dataset.esch);
        if (!s) return;
        const dt = normalizeDateParts(s["Exam Date"] ?? s.Date ?? s.date ?? s.examDate ?? "");
        container.querySelector("#mcSchId").value = s.id;
        container.querySelector("#mcSchCode").value = s["Paper Code"] ?? s.paperCode ?? s.code ?? "";
        container.querySelector("#mcSchDate").value = dt.iso || activeDate;
        container.querySelector("#mcSchShift").value = s.Shift ?? s.shift ?? "Morning";
        container.querySelector("#mcSchClass").value = s.Class ?? s.className ?? s.Course ?? s.course ?? "";
        container.querySelector("#mcSchSub").value = s.Subject ?? s.subject ?? s["Subject Name"] ?? "";
      })
    );
    el.querySelectorAll("[data-dsch]").forEach((btn) =>
      btn.addEventListener("click", async () => {
        try { await deleteScheduleItem(btn.dataset.dsch); showOk("Schedule deleted."); } catch (e) { showErr(e); }
      })
    );
  }
  container.querySelector("#mcClearSchBtn").addEventListener("click", () => {
    container.querySelector("#mcSchForm").reset();
    container.querySelector("#mcSchId").value = "";
  });
  container.querySelector("#mcSchForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await saveScheduleItem({
        id: container.querySelector("#mcSchId").value,
        paperCode: container.querySelector("#mcSchCode").value,
        date: container.querySelector("#mcSchDate").value,
        shift: container.querySelector("#mcSchShift").value,
        className: container.querySelector("#mcSchClass").value,
        subject: container.querySelector("#mcSchSub").value,
        username
      });
      container.querySelector("#mcSchForm").reset();
      container.querySelector("#mcSchId").value = "";
      showOk("Schedule saved.");
    } catch (err) { showErr(err); }
  });

  function renderLocks() {
    container.querySelector("#mcLockFrameText").textContent = `${activeDate} (${activeShift})`;
    const modWrap = container.querySelector("#mcModLocks");
    modWrap.innerHTML = LOCK_MODULES.map(([k, lbl]) => {
      const locked = Boolean(frameLocks?.[k]?.locked);
      return `<button type="button" class="${locked ? "warn" : "secondary"}" data-ml="${esc(k)}" data-mv="${locked ? "0" : "1"}">${locked ? "🔒" : "🔓"} ${esc(lbl)}</button>`;
    }).join("");
    modWrap.querySelectorAll("[data-ml]").forEach((btn) =>
      btn.addEventListener("click", async () => {
        try {
          await saveFrameModuleLock(activeDate, activeShift, btn.dataset.ml, btn.dataset.mv === "1", username);
          showOk("Module lock updated.");
        } catch (e) { showErr(e); }
      })
    );

    const codeWrap = container.querySelector("#mcCodeLocksTable");
    const entries = Object.entries(codeLocks || {});
    if (!entries.length) { codeWrap.innerHTML = "<small>No paper code locks for this frame.</small>"; return; }
    codeWrap.innerHTML = `<table><thead><tr><th>Paper Code</th><th>Status</th><th>Action</th></tr></thead><tbody>${
      entries.map(([code, obj]) => {
        const locked = Boolean(obj?.locked);
        return `<tr><td><b>${esc(code)}</b></td><td>${locked ? "🔒 Locked" : "🔓 Open"}</td><td><button type="button" class="ghost" data-toggle-code="${esc(code)}" data-next="${locked ? "0" : "1"}">${locked ? "Unlock" : "Lock"}</button></td></tr>`;
      }).join("")
    }</tbody></table>`;
    codeWrap.querySelectorAll("[data-toggle-code]").forEach((btn) =>
      btn.addEventListener("click", async () => {
        try {
          await saveFrameCodeLock(activeDate, activeShift, btn.dataset.toggleCode, btn.dataset.next === "1", username);
          showOk("Paper code lock updated.");
        } catch (e) { showErr(e); }
      })
    );
  }
  container.querySelector("#mcCodeLockForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await saveFrameCodeLock(
        activeDate,
        activeShift,
        container.querySelector("#mcLockCode").value,
        container.querySelector("#mcLockVal").value === "1",
        username
      );
      container.querySelector("#mcCodeLockForm").reset();
      showOk("Code lock saved.");
    } catch (err) { showErr(err); }
  });

  function bindFrameSubscriptions() {
    if (unsubOverrides) unsubOverrides();
    if (unsubLocks) unsubLocks();
    if (unsubCodeLocks) unsubCodeLocks();
    container.querySelector("#mcFrameLabel").textContent = `${activeDate} (${activeShift})`;
    unsubOverrides = subscribeShiftRoomOverrides(activeDate, activeShift, (d) => { shiftOverrides = d || {}; renderRooms(); });
    unsubLocks = subscribeFrameLocks(activeDate, activeShift, (d) => { frameLocks = d || {}; renderLocks(); });
    unsubCodeLocks = subscribeFrameCodeLocks(activeDate, activeShift, (d) => { codeLocks = d || {}; renderLocks(); });
  }

  unsubRooms = subscribeRoomsMaster((list) => { masterRooms = list; renderRooms(); });
  unsubStaff = subscribeStaff((list) => { staffList = list; renderStaff(); });
  unsubSch = subscribeSchedule((list) => { schList = list; renderSchedule(); });
  bindFrameSubscriptions();

  const api = {
    setFrame(nextDate, nextShift) {
      activeDate = nextDate || activeDate;
      activeShift = nextShift || activeShift;
      bindFrameSubscriptions();
    },
    destroy() {
      [unsubRooms, unsubOverrides, unsubStaff, unsubSch, unsubLocks, unsubCodeLocks].forEach((fn) => fn && fn());
    }
  };
  onFrameChange?.(api);
  return () => api.destroy();
}
