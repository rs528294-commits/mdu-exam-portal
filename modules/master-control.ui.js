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
  subscribeBeneficiaries,
  saveBeneficiary,
  deleteBeneficiary,
  subscribeSchedule,
  saveScheduleItem,
  deleteScheduleItem,
  subscribeLocks,
  toggleModuleLock,
  subscribeCodeLocks,
  saveCodeLock,
  deleteCodeLock,
  getStudentsPreview
} from "../services/master-control.service.js";

function esc(v) {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const LOCK_MODULES = [
  ["seatingPlans", "Seating Plan Studio"],
  ["memos", "Live Memo & Absentee"],
  ["dutyRoster", "Staff Duty Board"],
  ["billing", "3-Category Billing"],
  ["answerBooks", "Answer Sheet Record"],
  ["bookRegister", "Answer Book Register"]
];

export function mountMasterControl(container, { username, onRoomCount, onStaffCount, onScheduleCount, onStudentCount }) {
  const today = new Date().toISOString().slice(0, 10);
  let unsubs = [];
  let masterRooms = [];
  let shiftOverrides = {};
  let unsubOverrides = null;
  let staffList = [];
  let benList = [];
  let schList = [];

  container.innerHTML = `
    <div class="subtabs">
      <button type="button" class="subtab active" data-sub="rooms">Rooms & Shift Override</button>
      <button type="button" class="subtab" data-sub="staff">Staff Master</button>
      <button type="button" class="subtab" data-sub="beneficiaries">Staff Beneficiaries</button>
      <button type="button" class="subtab" data-sub="schedule">Exam Schedule</button>
      <button type="button" class="subtab" data-sub="locks">Locks & Paper Codes</button>
      <button type="button" class="subtab" data-sub="students">Students Preview</button>
    </div>

    <div id="mcMsg" class="ok"></div>
    <div id="mcErr" class="err"></div>

    <!-- ROOMS -->
    <div class="subpane" data-pane="rooms">
      <div class="subbox">
        <div class="row">
          <input id="mcShiftDate" type="date" value="${today}" />
          <select id="mcShiftName">
            <option value="morning">Morning</option>
            <option value="evening">Evening</option>
          </select>
          <select id="mcOverrideRoom"><option value="">Select Room</option></select>
          <button id="mcResetOvBtn" type="button" class="warn">Reset Shift Override</button>
        </div>
      </div>
      <form id="mcRoomForm" class="row" style="margin-bottom:8px;">
        <input id="mcRoomId" type="hidden" />
        <input id="mcRoomName" placeholder="Room Name" required />
        <input id="mcRoomCap" type="number" min="0" placeholder="Capacity" style="width:105px;" />
        <input id="mcRoomRows" placeholder="Rows [8,8,7,7]" required style="width:170px;" />
        <button type="submit">Save Master</button>
        <button id="mcSaveShiftBtn" type="button" class="secondary">Save for Date & Shift</button>
        <button id="mcClearRoomBtn" type="button" class="ghost">Clear</button>
      </form>
      <div id="mcRoomsTable"></div>
    </div>

    <!-- STAFF -->
    <div class="subpane hidden" data-pane="staff">
      <form id="mcStaffForm" class="row" style="margin-bottom:8px;">
        <input id="mcStaffId" type="hidden" />
        <input id="mcStaffName" placeholder="Full Name" required />
        <input id="mcStaffDesig" placeholder="Designation" />
        <input id="mcStaffMob" placeholder="Mobile" style="width:130px;" />
        <input id="mcStaffCat" placeholder="Category (Supdt/Invig/etc.)" />
        <button type="submit">Save Staff</button>
        <button id="mcClearStaffBtn" type="button" class="ghost">Clear</button>
      </form>
      <div id="mcStaffTable"></div>
    </div>

    <!-- BENEFICIARIES -->
    <div class="subpane hidden" data-pane="beneficiaries">
      <form id="mcBenForm" class="row" style="margin-bottom:8px;">
        <input id="mcBenId" type="hidden" />
        <input id="mcBenName" placeholder="Name" required />
        <input id="mcBenBank" placeholder="Bank Name" />
        <input id="mcBenAcc" placeholder="Account No" />
        <input id="mcBenIfsc" placeholder="IFSC" style="width:120px;" />
        <input id="mcBenPan" placeholder="PAN" style="width:110px;" />
        <input id="mcBenMob" placeholder="Mobile" style="width:120px;" />
        <button type="submit">Save Beneficiary</button>
        <button id="mcClearBenBtn" type="button" class="ghost">Clear</button>
      </form>
      <div id="mcBenTable"></div>
    </div>

    <!-- SCHEDULE -->
    <div class="subpane hidden" data-pane="schedule">
      <form id="mcSchForm" class="row" style="margin-bottom:8px;">
        <input id="mcSchId" type="hidden" />
        <input id="mcSchDate" type="date" value="${today}" required />
        <select id="mcSchShift"><option value="Morning">Morning</option><option value="Evening">Evening</option></select>
        <input id="mcSchCode" placeholder="Paper Code" required style="width:120px;" />
        <input id="mcSchSub" placeholder="Subject" />
        <input id="mcSchClass" placeholder="Class" style="width:120px;" />
        <button type="submit">Save Schedule</button>
        <button id="mcClearSchBtn" type="button" class="ghost">Clear</button>
      </form>
      <div id="mcSchTable"></div>
    </div>

    <!-- LOCKS -->
    <div class="subpane hidden" data-pane="locks">
      <div class="subbox">
        <strong style="display:block;margin-bottom:8px;">Module Locks</strong>
        <div id="mcModuleLocks" class="row"></div>
      </div>
      <form id="mcCodeLockForm" class="row" style="margin-bottom:8px;">
        <input id="mcLockCode" placeholder="Paper Code" required style="width:120px;" />
        <input id="mcLockDate" type="date" value="${today}" />
        <select id="mcLockShift"><option value="Morning">Morning</option><option value="Evening">Evening</option></select>
        <select id="mcLockState"><option value="true">Lock</option><option value="false">Unlock</option></select>
        <button type="submit">Save Paper Lock</button>
      </form>
      <div id="mcCodeLocksTable"></div>
    </div>

    <!-- STUDENTS -->
    <div class="subpane hidden" data-pane="students">
      <div id="mcStudentsWrap"><small>Click to load preview...</small></div>
    </div>
  `;

  const msgEl = container.querySelector("#mcMsg");
  const errEl = container.querySelector("#mcErr");
  const showOk = (t) => { msgEl.textContent = t; errEl.textContent = ""; };
  const showErr = (e) => { errEl.textContent = e?.message || String(e); msgEl.textContent = ""; };

  // Subtab switching
  container.querySelectorAll(".subtab").forEach((btn) => {
    btn.addEventListener("click", async () => {
      container.querySelectorAll(".subtab").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const target = btn.getAttribute("data-sub");
      container.querySelectorAll(".subpane").forEach((p) => {
        p.classList.toggle("hidden", p.getAttribute("data-pane") !== target);
      });
      if (target === "students") {
        try {
          const { total, sample } = await getStudentsPreview(30);
          onStudentCount?.(total);
          const wrap = container.querySelector("#mcStudentsWrap");
          if (!sample.length) {
            wrap.innerHTML = "<small>No students found.</small>";
            return;
          }
          const cols = Object.keys(sample[0]).filter((k) => k !== "id").slice(0, 6);
          wrap.innerHTML = `<small>Showing first ${sample.length} of <b>${total}</b> students</small>
            <table><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>
            <tbody>${sample.map((r) => `<tr>${cols.map((c) => `<td>${esc(r[c])}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
        } catch (e) { showErr(e); }
      }
    });
  });

  // Rooms logic
  const shiftDateEl = container.querySelector("#mcShiftDate");
  const shiftNameEl = container.querySelector("#mcShiftName");
  const ovRoomEl = container.querySelector("#mcOverrideRoom");

  function fillRoom(roomId) {
    const base = masterRooms.find((r) => r.id === roomId);
    if (!base) return;
    const ov = shiftOverrides[roomId];
    const rows = ov ? normalizeRows(ov.Row ?? ov.rows ?? base.rows) : base.rows;
    const cap = ov ? Number(ov.Capacity ?? ov.capacity ?? rowsCapacity(rows)) : base.capacity;
    container.querySelector("#mcRoomId").value = base.id;
    container.querySelector("#mcRoomName").value = base.roomName;
    container.querySelector("#mcRoomCap").value = cap;
    container.querySelector("#mcRoomRows").value = JSON.stringify(rows);
    ovRoomEl.value = base.id;
  }

  function renderRooms() {
    onRoomCount?.(masterRooms.length);
    const cur = ovRoomEl.value;
    ovRoomEl.innerHTML = `<option value="">Select Room</option>` + masterRooms.map((r) => `<option value="${esc(r.id)}">${esc(r.roomName)}</option>`).join("");
    if (masterRooms.some((r) => r.id === cur)) ovRoomEl.value = cur;

    container.querySelector("#mcRoomsTable").innerHTML = !masterRooms.length
      ? "<small>No rooms found.</small>"
      : `<table><thead><tr><th>Room</th><th>Base Cap</th><th>Base Rows</th><th>Shift Cap</th><th>Shift Rows</th><th>Status</th><th></th></tr></thead><tbody>${
          masterRooms.map((b) => {
            const ov = shiftOverrides[b.id];
            const er = ov ? normalizeRows(ov.Row ?? ov.rows ?? b.rows) : b.rows;
            const ec = ov ? Number(ov.Capacity ?? ov.capacity ?? rowsCapacity(er)) : b.capacity;
            return `<tr><td>${esc(b.roomName)}</td><td>${esc(b.capacity)}</td><td>${esc(JSON.stringify(b.rows))}</td><td><b>${esc(ec)}</b></td><td>${esc(JSON.stringify(er))}</td><td>${ov ? '<span class="badge badge-ov">Override</span>' : '<span class="badge badge-base">Master</span>'}</td><td><button type="button" class="ghost" data-edit-room="${esc(b.id)}">Edit</button></td></tr>`;
          }).join("")
        }</tbody></table>`;

    container.querySelectorAll("[data-edit-room]").forEach((b) => b.addEventListener("click", () => fillRoom(b.dataset.editRoom)));
  }

  function resubOv() {
    if (unsubOverrides) unsubOverrides();
    unsubOverrides = subscribeShiftRoomOverrides(shiftDateEl.value, shiftNameEl.value, (d) => {
      shiftOverrides = d || {};
      renderRooms();
    });
  }

  unsubs.push(subscribeRoomsMaster((list) => { masterRooms = list; renderRooms(); }));
  resubOv();
  shiftDateEl.addEventListener("change", resubOv);
  shiftNameEl.addEventListener("change", resubOv);
  ovRoomEl.addEventListener("change", () => ovRoomEl.value && fillRoom(ovRoomEl.value));
  container.querySelector("#mcClearRoomBtn").addEventListener("click", () => {
    container.querySelector("#mcRoomForm").reset();
    container.querySelector("#mcRoomId").value = "";
  });
  container.querySelector("#mcRoomForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await saveMasterRoom({
        id: container.querySelector("#mcRoomId").value,
        roomName: container.querySelector("#mcRoomName").value,
        capacity: container.querySelector("#mcRoomCap").value,
        rows: container.querySelector("#mcRoomRows").value,
        username
      });
      showOk("Master room saved.");
    } catch (err) { showErr(err); }
  });
  container.querySelector("#mcSaveShiftBtn").addEventListener("click", async () => {
    try {
      await saveShiftRoomOverride({
        date: shiftDateEl.value,
        shift: shiftNameEl.value,
        roomId: container.querySelector("#mcRoomId").value || ovRoomEl.value,
        capacity: container.querySelector("#mcRoomCap").value,
        rows: container.querySelector("#mcRoomRows").value,
        username
      });
      showOk(`Override saved for ${shiftDateEl.value} (${shiftNameEl.value}).`);
    } catch (err) { showErr(err); }
  });
  container.querySelector("#mcResetOvBtn").addEventListener("click", async () => {
    try {
      const id = container.querySelector("#mcRoomId").value || ovRoomEl.value;
      if (!id) throw new Error("Select a room first");
      await resetShiftRoomOverride(shiftDateEl.value, shiftNameEl.value, id);
      fillRoom(id);
      showOk("Shift override reset.");
    } catch (err) { showErr(err); }
  });

  // Staff logic
  unsubs.push(subscribeStaff((list) => {
    staffList = list;
    onStaffCount?.(list.length);
    container.querySelector("#mcStaffTable").innerHTML = !list.length
      ? "<small>No staff found.</small>"
      : `<table><thead><tr><th>Name</th><th>Designation</th><th>Mobile</th><th>Category</th><th></th></tr></thead><tbody>${
          list.map((s) => `<tr><td>${esc(s.Name ?? s.name)}</td><td>${esc(s.Designation ?? s.designation)}</td><td>${esc(s.Mobile ?? s.mobile)}</td><td>${esc(s.Category ?? s.category)}</td><td><button type="button" class="ghost" data-es="${esc(s.id)}">Edit</button> <button type="button" class="ghost" data-ds="${esc(s.id)}">Del</button></td></tr>`).join("")
        }</tbody></table>`;
    container.querySelectorAll("[data-es]").forEach((b) => b.addEventListener("click", () => {
      const s = staffList.find((x) => x.id === b.dataset.es);
      if (!s) return;
      container.querySelector("#mcStaffId").value = s.id;
      container.querySelector("#mcStaffName").value = s.Name ?? s.name ?? "";
      container.querySelector("#mcStaffDesig").value = s.Designation ?? s.designation ?? "";
      container.querySelector("#mcStaffMob").value = s.Mobile ?? s.mobile ?? "";
      container.querySelector("#mcStaffCat").value = s.Category ?? s.category ?? "";
    }));
    container.querySelectorAll("[data-ds]").forEach((b) => b.addEventListener("click", async () => {
      try { await deleteStaff(b.dataset.ds); showOk("Staff deleted."); } catch (e) { showErr(e); }
    }));
  }));
  container.querySelector("#mcClearStaffBtn").addEventListener("click", () => {
    container.querySelector("#mcStaffForm").reset();
    container.querySelector("#mcStaffId").value = "";
  });
  container.querySelector("#mcStaffForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await saveStaff({
        id: container.querySelector("#mcStaffId").value,
        name: container.querySelector("#mcStaffName").value,
        designation: container.querySelector("#mcStaffDesig").value,
        mobile: container.querySelector("#mcStaffMob").value,
        category: container.querySelector("#mcStaffCat").value,
        username
      });
      container.querySelector("#mcStaffForm").reset();
      container.querySelector("#mcStaffId").value = "";
      showOk("Staff saved.");
    } catch (err) { showErr(err); }
  });

  // Beneficiaries logic
  unsubs.push(subscribeBeneficiaries((list) => {
    benList = list;
    container.querySelector("#mcBenTable").innerHTML = !list.length
      ? "<small>No beneficiaries found.</small>"
      : `<table><thead><tr><th>Name</th><th>Bank</th><th>Account</th><th>IFSC</th><th>PAN</th><th></th></tr></thead><tbody>${
          list.map((b) => `<tr><td>${esc(b.Name ?? b.name)}</td><td>${esc(b["Bank Name"] ?? b.bankName)}</td><td>${esc(b["Account No"] ?? b.accountNo)}</td><td>${esc(b.IFSC ?? b.ifsc)}</td><td>${esc(b.PAN ?? b.pan)}</td><td><button type="button" class="ghost" data-db="${esc(b.id)}">Del</button></td></tr>`).join("")
        }</tbody></table>`;
    container.querySelectorAll("[data-db]").forEach((b) => b.addEventListener("click", async () => {
      try { await deleteBeneficiary(b.dataset.db); showOk("Beneficiary deleted."); } catch (e) { showErr(e); }
    }));
  }));
  container.querySelector("#mcClearBenBtn").addEventListener("click", () => {
    container.querySelector("#mcBenForm").reset();
    container.querySelector("#mcBenId").value = "";
  });
  container.querySelector("#mcBenForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await saveBeneficiary({
        id: container.querySelector("#mcBenId").value,
        name: container.querySelector("#mcBenName").value,
        bankName: container.querySelector("#mcBenBank").value,
        accountNo: container.querySelector("#mcBenAcc").value,
        ifsc: container.querySelector("#mcBenIfsc").value,
        pan: container.querySelector("#mcBenPan").value,
        mobile: container.querySelector("#mcBenMob").value,
        username
      });
      container.querySelector("#mcBenForm").reset();
      showOk("Beneficiary saved.");
    } catch (err) { showErr(err); }
  });

  // Schedule logic
  unsubs.push(subscribeSchedule((list) => {
    schList = list;
    onScheduleCount?.(list.length);
    container.querySelector("#mcSchTable").innerHTML = !list.length
      ? "<small>No exam schedule found.</small>"
      : `<table><thead><tr><th>Date</th><th>Shift</th><th>Paper Code</th><th>Subject</th><th>Class</th><th></th></tr></thead><tbody>${
          list.map((s) => `<tr><td>${esc(s.Date ?? s.date)}</td><td>${esc(s.Shift ?? s.shift)}</td><td>${esc(s["Paper Code"] ?? s.paperCode)}</td><td>${esc(s.Subject ?? s.subject)}</td><td>${esc(s.Class ?? s.className)}</td><td><button type="button" class="ghost" data-dsch="${esc(s.id)}">Del</button></td></tr>`).join("")
        }</tbody></table>`;
    container.querySelectorAll("[data-dsch]").forEach((b) => b.addEventListener("click", async () => {
      try { await deleteScheduleItem(b.dataset.dsch); showOk("Schedule deleted."); } catch (e) { showErr(e); }
    }));
  }));
  container.querySelector("#mcClearSchBtn").addEventListener("click", () => {
    container.querySelector("#mcSchForm").reset();
    container.querySelector("#mcSchId").value = "";
  });
  container.querySelector("#mcSchForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await saveScheduleItem({
        id: container.querySelector("#mcSchId").value,
        date: container.querySelector("#mcSchDate").value,
        shift: container.querySelector("#mcSchShift").value,
        paperCode: container.querySelector("#mcSchCode").value,
        subject: container.querySelector("#mcSchSub").value,
        className: container.querySelector("#mcSchClass").value,
        username
      });
      container.querySelector("#mcSchForm").reset();
      showOk("Schedule item saved.");
    } catch (err) { showErr(err); }
  });

  // Module & code locks
  unsubs.push(subscribeLocks((locks) => {
    const wrap = container.querySelector("#mcModuleLocks");
    wrap.innerHTML = LOCK_MODULES.map(([k, label]) => {
      const isLocked = Boolean(locks?.[k]?.locked);
      return `<button type="button" class="${isLocked ? "warn" : "secondary"}" data-lock-mod="${esc(k)}" data-lock-val="${isLocked ? "0" : "1"}">${isLocked ? "🔒" : "🔓"} ${esc(label)}</button>`;
    }).join("");
    wrap.querySelectorAll("[data-lock-mod]").forEach((btn) => btn.addEventListener("click", async () => {
      try {
        await toggleModuleLock(btn.dataset.lockMod, btn.dataset.lockVal === "1", username);
        showOk("Module lock updated.");
      } catch (e) { showErr(e); }
    }));
  }));
  unsubs.push(subscribeCodeLocks((list) => {
    container.querySelector("#mcCodeLocksTable").innerHTML = !list.length
      ? "<small>No paper code locks.</small>"
      : `<table><thead><tr><th>Paper Code</th><th>Date</th><th>Shift</th><th>Status</th><th></th></tr></thead><tbody>${
          list.map((l) => `<tr><td>${esc(l["Paper Code"] ?? l.paperCode)}</td><td>${esc(l.Date ?? l.date)}</td><td>${esc(l.Shift ?? l.shift)}</td><td>${l.locked ? "🔒 Locked" : "🔓 Open"}</td><td><button type="button" class="ghost" data-dl="${esc(l.id)}">Del</button></td></tr>`).join("")
        }</tbody></table>`;
    container.querySelectorAll("[data-dl]").forEach((b) => b.addEventListener("click", async () => {
      try { await deleteCodeLock(b.dataset.dl); showOk("Paper lock deleted."); } catch (e) { showErr(e); }
    }));
  }));
  container.querySelector("#mcCodeLockForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await saveCodeLock({
        paperCode: container.querySelector("#mcLockCode").value,
        date: container.querySelector("#mcLockDate").value,
        shift: container.querySelector("#mcLockShift").value,
        locked: container.querySelector("#mcLockState").value === "true",
        username
      });
      container.querySelector("#mcCodeLockForm").reset();
      showOk("Paper code lock saved.");
    } catch (err) { showErr(err); }
  });

  return () => {
    unsubs.forEach((fn) => typeof fn === "function" && fn());
    if (unsubOverrides) unsubOverrides();
    unsubs = [];
  };
}
