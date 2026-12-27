import { subscribeRoomsMaster } from "../services/rooms.service.js";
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
  uploadCentreStatementRows,
  syncMasterWorkbookData,
  getStudentsPage,
  normalizeQpid
} from "../services/master-control.service.js";
import { normDateISO, normShift } from "../services/center-db.service.js";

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
  return p.length === 3 && p[0].length === 4 ? `${p[2]}-${p[1]}-${p[0]}` : d || "-";
}

function cleanCourseOnly(course) {
  return String(course || "").replace(/\s*sem[-\s]*\d+\s*$/i, "").trim();
}

function extractSemNum(semester, courseFallback = "") {
  const raw = String(semester || "").trim().replace(/^sem[-\s]*/i, "");
  if (raw) return raw;
  const m = String(courseFallback || "").match(/sem[-\s]*(\d+)/i);
  return m ? m[1] : "";
}

function shiftRank(shift) {
  const s = String(shift || "").trim().toLowerCase();
  if (s === "morning" || s === "m" || s.startsWith("morn")) return 0;
  if (s === "evening" || s === "e" || s.startsWith("eve")) return 1;
  return 2;
}

function sortScheduleRows(list = []) {
  return [...list].sort((a, b) => {
    const da = normDateISO(a["Exam Date"] ?? a.Date ?? a.date ?? a.examDate ?? "");
    const db = normDateISO(b["Exam Date"] ?? b.Date ?? b.date ?? b.examDate ?? "");
    if (da !== db) return da.localeCompare(db);

    const sa = normShift(a.Shift ?? a.shift ?? "Morning");
    const sb = normShift(b.Shift ?? b.shift ?? "Morning");
    const sr = shiftRank(sa) - shiftRank(sb);
    if (sr !== 0) return sr;

    const qa = normalizeQpid(a["Paper Code"] ?? a.paperCode ?? a.code ?? "");
    const qb = normalizeQpid(b["Paper Code"] ?? b.paperCode ?? b.code ?? "");
    return qa.localeCompare(qb);
  });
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
  let activeDate = normDateISO(frame?.date) || new Date().toISOString().slice(0, 10);
  let activeShift = normShift(frame?.shift || "Morning");

  let roomsCount = 0;
  let staffList = [];
  let schList = [];
  let frameLocks = {};
  let codeLocks = {};
  let qpidMetaMap = {};

  let stPage = 1;
  let stPageSize = "50";
  let stQuery = "";

  let unsubRooms = null;
  let unsubStaff = null;
  let unsubSch = null;
  let unsubLocks = null;
  let unsubCodeLocks = null;
  let destroyed = false;

  container.innerHTML = `
    <div class="subbox">
      <div class="row" style="justify-content:space-between;margin-bottom:8px;">
        <strong>Master File &amp; Centre Statement Hub</strong>
        <button type="button" id="mcDlTemplateBtn" class="ghost">Download Master Format (.xlsx)</button>
      </div>
      <div class="row" style="margin-bottom:8px;">
        <input type="file" id="mcMasterFile" accept=".xlsx,.xls" />
        <button type="button" id="mcSyncMasterBtn">Sync Master File</button>
        <span id="mcMasterStatus" class="small ok"></span>
      </div>
      <div class="row">
        <label class="small fw-bold">Upload Cut-List / Statement (.xlsx):
          <input type="file" id="mcStmtFile" accept=".xlsx,.xls" />
        </label>
        <button type="button" id="mcUploadStmtBtn" class="secondary">Upload Cut-List</button>
        <span id="mcStmtStatus" class="small ok"></span>
      </div>
    </div>

    <div class="subtabs">
      <button type="button" class="subtab active" data-sub="staff">Staff &amp; Ben ID</button>
      <button type="button" class="subtab" data-sub="schedule">Exam Schedule</button>
      <button type="button" class="subtab" data-sub="locks">Frame &amp; Code Locks</button>
      <button type="button" class="subtab" data-sub="students">Students</button>
    </div>

    <div id="mcMsg" class="ok"></div>
    <div id="mcErr" class="err"></div>

    <div class="subpane" data-pane="staff">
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

    <div class="subpane hidden" data-pane="schedule">
      <form id="mcSchForm" class="row" style="margin-bottom:8px;">
        <input id="mcSchId" type="hidden" />
        <input id="mcSchCode" placeholder="QPID (e.g. 61251 / 61251-A)" required style="width:180px;" />
        <input id="mcSchDate" type="date" value="${esc(activeDate)}" required />
        <select id="mcSchShift">
          <option value="Morning">Morning</option>
          <option value="Evening">Evening</option>
        </select>
        <input id="mcSchClass" placeholder="Course / Class (Auto)" style="width:185px;" />
        <input id="mcSchSem" placeholder="Sem (Auto)" style="width:95px;" />
        <input id="mcSchSub" placeholder="Subject (Auto)" style="min-width:190px;" />
        <button type="submit">Save / Update</button>
        <button type="button" id="mcClearSchBtn" class="ghost">Clear</button>
      </form>
      <div id="mcSchTable"></div>
    </div>

    <div class="subpane hidden" data-pane="locks">
      <div class="subbox">
        <strong style="display:block;margin-bottom:8px;">Module Locks — <span id="mcLockFrameText">${esc(fmtDate(activeDate))} (${esc(activeShift)})</span></strong>
        <div id="mcModLocks" class="row"></div>
      </div>
      <form id="mcCodeLockForm" class="row" style="margin-bottom:8px;">
        <input id="mcLockCode" placeholder="QPID (e.g. 61251-A)" required style="width:170px;" />
        <select id="mcLockVal">
          <option value="1">Lock</option>
          <option value="0">Unlock</option>
        </select>
        <button type="submit">Save Code Lock</button>
      </form>
      <div id="mcCodeLocksTable"></div>
    </div>

    <div class="subpane hidden" data-pane="students">
      <div class="subbox row" style="justify-content:space-between;">
        <div class="row">
          <input id="stSearchInput" placeholder="Search Roll No / QPID / Name / Course / Type" style="min-width:250px;" />
          <label class="small fw-bold">Per Page:
            <select id="stPageSizeSelect">
              <option value="30">30</option>
              <option value="50" selected>50</option>
              <option value="100">100</option>
              <option value="250">250</option>
              <option value="500">500</option>
              <option value="ALL">All</option>
            </select>
          </label>
          <button type="button" id="stExportFilteredBtn" class="secondary">Export Filtered (.xlsx)</button>
          <button type="button" id="stExportAllBtn" class="ghost">Export All (.xlsx)</button>
        </div>
        <div class="row">
          <button type="button" class="ghost" id="stPrevBtn">◀ Prev</button>
          <span id="stPageInfo" class="small fw-bold">Page 1 / 1</span>
          <button type="button" class="ghost" id="stNextBtn">Next ▶</button>
        </div>
      </div>
      <div id="mcStudentsBox"><small>Open tab to load students...</small></div>
    </div>
  `;

  const msgEl = container.querySelector("#mcMsg");
  const errEl = container.querySelector("#mcErr");
  const showOk = (t) => { msgEl.textContent = t; errEl.textContent = ""; };
  const showErr = (e) => { errEl.textContent = e?.message || String(e); msgEl.textContent = ""; };

  function pushCounts() {
    const payload = {};
    if (roomsCount > 0) payload.rooms = roomsCount;
    if (staffList.length > 0) payload.staff = staffList.length;
    if (schList.length > 0) payload.schedule = schList.length;
    if (Object.keys(payload).length) onCounts?.(payload);
  }

  async function loadQpidMetaMap() {
    try {
      const data = await getStudentsPage({ page: 1, pageSize: "ALL", query: "" });
      if (destroyed) return;
      const map = {};
      data.rows.forEach((r) => {
        const code = normalizeQpid(r.paperCode);
        if (!code) return;
        if (!map[code]) {
          map[code] = {
            className: cleanCourseOnly(r.course || ""),
            semester: extractSemNum(r.semester, r.course),
            subject: r.subjectName || ""
          };
        } else {
          if (!map[code].className && r.course) map[code].className = cleanCourseOnly(r.course);
          if (!map[code].semester && r.semester) map[code].semester = extractSemNum(r.semester, r.course);
          if (!map[code].subject && r.subjectName) map[code].subject = r.subjectName;
        }
      });
      qpidMetaMap = map;
      if (data.totalAll > 0) onCounts?.({ students: data.totalAll });
      renderSchedule();
    } catch (_) {}
  }

  function exportStudentsExcel(rows, fileLabel) {
    if (typeof XLSX === "undefined") return showErr("SheetJS (XLSX) library load nahi hui.");
    if (!rows || !rows.length) return showErr("Export karne ke liye koi student record nahi hai.");
    const aoa = [
      ["Course", "QPID / Paper Code", "Roll No", "Semester", "Student Name", "Subject Name", "Type"],
      ...rows.map((r) => [r.course, r.paperCode, r.rollNo, r.semester, r.studentName, r.subjectName, r.type || ""])
    ];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), "Students");
    XLSX.writeFile(wb, `Students_${fileLabel}_${activeDate}.xlsx`);
    showOk(`${rows.length} student records Excel mein export ho gaye.`);
  }

  container.querySelector("#mcDlTemplateBtn").addEventListener("click", () => {
    if (typeof XLSX === "undefined") return showErr("SheetJS (XLSX) library load nahi hui.");
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Roll No", "Student Name", "Course", "Semester", "Paper Code", "Subject Name", "Type"]]), "Students");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Name", "Designation", "Beneficiary ID"]]), "Staff");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Room Name", "Capacity"]]), "Rooms");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Paper Code", "Exam Date", "Shift"]]), "Schedule");
    XLSX.writeFile(wb, "MDU_Master_Format.xlsx");
  });

  container.querySelector("#mcSyncMasterBtn").addEventListener("click", () => {
    const file = container.querySelector("#mcMasterFile").files[0];
    if (!file) return showErr("Pehle Master Excel file chunein.");
    if (typeof XLSX === "undefined") return showErr("SheetJS (XLSX) library load nahi hui.");
    const statusEl = container.querySelector("#mcMasterStatus");
    statusEl.textContent = "Syncing...";
    const reader = new FileReader();
    reader.onload = async (ev) => {
      try {
        const wb = XLSX.read(new Uint8Array(ev.target.result), { type: "array" });
        const payload = {
          students: wb.Sheets.Students ? XLSX.utils.sheet_to_json(wb.Sheets.Students) : [],
          staff: wb.Sheets.Staff ? XLSX.utils.sheet_to_json(wb.Sheets.Staff) : [],
          rooms: wb.Sheets.Rooms ? XLSX.utils.sheet_to_json(wb.Sheets.Rooms) : [],
          schedule: wb.Sheets.Schedule ? XLSX.utils.sheet_to_json(wb.Sheets.Schedule) : []
        };
        const res = await syncMasterWorkbookData(payload, username);
        statusEl.textContent = `Synced: Students +${res.studentsAdded} (Filled: ${res.studentsFilled}, Skipped: ${res.studentsSkipped}), Staff ${res.staffSaved}, Rooms ${res.roomsSaved}, Schedule ${res.scheduleSaved}`;
        container.querySelector("#mcMasterFile").value = "";
        await loadQpidMetaMap();
        await loadStudentsTable();
      } catch (e) { statusEl.textContent = ""; showErr(e); }
    };
    reader.readAsArrayBuffer(file);
  });

  container.querySelector("#mcUploadStmtBtn").addEventListener("click", () => {
    const file = container.querySelector("#mcStmtFile").files[0];
    if (!file) return showErr("Pehle Cut-List / Statement (.xlsx) file chunein.");
    if (typeof XLSX === "undefined") return showErr("SheetJS (XLSX) library load nahi hui.");
    const statusEl = container.querySelector("#mcStmtStatus");
    statusEl.textContent = "Uploading...";
    const reader = new FileReader();
    reader.onload = async (ev) => {
      try {
        const wb = XLSX.read(new Uint8Array(ev.target.result), { type: "array" });
        const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]]);
        const res = await uploadCentreStatementRows(rows, username);
        statusEl.textContent = `Added ${res.added}, Filled ${res.filledBlanks}, Skipped ${res.skipped} (Total: ${res.totalAfter})`;
        container.querySelector("#mcStmtFile").value = "";
        await loadQpidMetaMap();
        await loadStudentsTable();
      } catch (e) { statusEl.textContent = ""; showErr(e); }
    };
    reader.readAsArrayBuffer(file);
  });

  async function loadStudentsTable() {
    try {
      const data = await getStudentsPage({ page: stPage, pageSize: stPageSize, query: stQuery });
      if (destroyed) return;
      stPage = data.page;
      if (data.totalAll > 0) onCounts?.({ students: data.totalAll });
      container.querySelector("#stPageInfo").textContent =
        `Page ${data.page} / ${data.totalPages} (${data.startIndex}-${data.endIndex} of ${data.totalFiltered})`;
      container.querySelector("#stPrevBtn").disabled = data.page <= 1;
      container.querySelector("#stNextBtn").disabled = data.page >= data.totalPages;

      const box = container.querySelector("#mcStudentsBox");
      if (!data.rows.length) { box.innerHTML = "<small>No matching students.</small>"; return; }
      box.innerHTML = `<table><thead><tr><th>Course</th><th>QPID / Paper Code</th><th>Roll No</th><th>Sem</th><th>Student Name</th><th>Subject Name</th><th>Type</th></tr></thead><tbody>${
        data.rows.map((r) => `<tr>
          <td>${esc(r.course)}</td><td><b>${esc(r.paperCode)}</b></td><td>${esc(r.rollNo)}</td>
          <td>${esc(r.semester)}</td><td>${esc(r.studentName)}</td><td>${esc(r.subjectName)}</td><td>${esc(r.type)}</td>
        </tr>`).join("")
      }</tbody></table>`;
    } catch (e) { showErr(e); }
  }

  container.querySelector("#stSearchInput").addEventListener("input", (e) => { stQuery = e.target.value; stPage = 1; loadStudentsTable(); });
  container.querySelector("#stPageSizeSelect").addEventListener("change", (e) => { stPageSize = e.target.value; stPage = 1; loadStudentsTable(); });
  container.querySelector("#stPrevBtn").addEventListener("click", () => { if (stPage > 1) { stPage--; loadStudentsTable(); } });
  container.querySelector("#stNextBtn").addEventListener("click", () => { stPage++; loadStudentsTable(); });
  container.querySelector("#stExportFilteredBtn").addEventListener("click", async () => {
    const data = await getStudentsPage({ page: 1, pageSize: "ALL", query: stQuery });
    exportStudentsExcel(data.rows, stQuery.trim() ? "Filtered" : "All");
  });
  container.querySelector("#stExportAllBtn").addEventListener("click", async () => {
    const data = await getStudentsPage({ page: 1, pageSize: "ALL", query: "" });
    exportStudentsExcel(data.rows, "All");
  });

  container.querySelectorAll(".subtab").forEach((btn) => {
    btn.addEventListener("click", async () => {
      container.querySelectorAll(".subtab").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const sub = btn.dataset.sub;
      container.querySelectorAll(".subpane").forEach((p) => p.classList.toggle("hidden", p.dataset.pane !== sub));
      if (sub === "students") await loadStudentsTable();
    });
  });

  function renderStaff() {
    pushCounts();
    const listEl = container.querySelector("#mcStaffList");
    if (!staffList.length) { listEl.innerHTML = "<small>No staff added.</small>"; return; }
    listEl.innerHTML = `<table><thead><tr><th>Name</th><th>Designation</th><th>Beneficiary ID</th><th>Actions</th></tr></thead><tbody>${
      staffList.map((s) => {
        const ben = s["Beneficiary ID"] ?? s.beneficiaryId ?? "";
        return `<tr><td><b>${esc(s.Name ?? s.name)}</b></td><td>${esc(s.Designation ?? s.designation)}</td><td>${ben ? `<span class="badge badge-base">${esc(ben)}</span>` : "-"}</td><td><button type="button" class="ghost" data-es="${esc(s.id)}">Edit</button> <button type="button" class="ghost" data-ds="${esc(s.id)}">Del</button></td></tr>`;
      }).join("")
    }</tbody></table>`;
    listEl.querySelectorAll("[data-es]").forEach((btn) => btn.addEventListener("click", () => {
      const s = staffList.find((x) => x.id === btn.dataset.es);
      if (!s) return;
      container.querySelector("#mcStaffId").value = s.id;
      container.querySelector("#mcStaffName").value = s.Name ?? s.name ?? "";
      container.querySelector("#mcStaffDesig").value = s.Designation ?? s.designation ?? "Asstt.";
      container.querySelector("#mcStaffBen").value = s["Beneficiary ID"] ?? s.beneficiaryId ?? "";
      container.querySelector("#mcStaffSubmitBtn").textContent = "Update Staff";
    }));
    listEl.querySelectorAll("[data-ds]").forEach((btn) => btn.addEventListener("click", async () => {
      if (!confirm("Delete staff?")) return;
      await deleteStaff(btn.dataset.ds);
      showOk("Staff deleted.");
    }));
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

  const schCodeEl = container.querySelector("#mcSchCode");
  const schClassEl = container.querySelector("#mcSchClass");
  const schSemEl = container.querySelector("#mcSchSem");
  const schSubEl = container.querySelector("#mcSchSub");
  schCodeEl.addEventListener("input", () => {
    const meta = qpidMetaMap[normalizeQpid(schCodeEl.value)];
    if (meta) {
      if (!schClassEl.value.trim()) schClassEl.value = meta.className || "";
      if (!schSemEl.value.trim()) schSemEl.value = meta.semester || "";
      if (!schSubEl.value.trim()) schSubEl.value = meta.subject || "";
    }
  });

  function renderSchedule() {
    pushCounts();
    const el = container.querySelector("#mcSchTable");
    if (!schList.length) { el.innerHTML = "<small>No schedule rows.</small>"; return; }
    const sortedList = sortScheduleRows(schList);
    el.innerHTML = `<table><thead><tr><th>QPID / Code</th><th>Date</th><th>Shift</th><th>Class</th><th>Sem</th><th>Subject</th><th>Actions</th></tr></thead><tbody>${
      sortedList.map((s) => {
        const dt = normDateISO(s["Exam Date"] ?? s.Date ?? s.date ?? s.examDate ?? "");
        const qpid = normalizeQpid(s["Paper Code"] ?? s.paperCode ?? s.code ?? "");
        const stMeta = qpidMetaMap[qpid] || {};
        const rawCls = s.Class || s.className || s.Course || s.course || stMeta.className || "";
        const semRaw = s.Semester || s.semester || s.Sem || s.sem || stMeta.semester || "";
        const cls = cleanCourseOnly(rawCls) || "-";
        const sem = extractSemNum(semRaw, rawCls) || "-";
        const sub = s.Subject || s.subject || s["Subject Name"] || stMeta.subject || "-";
        const sh = normShift(s.Shift ?? s.shift ?? "Morning");
        return `<tr><td><b>${esc(qpid)}</b></td><td>${esc(fmtDate(dt))}</td><td>${esc(sh)}</td><td>${esc(cls)}</td><td>${esc(sem)}</td><td>${esc(sub)}</td><td><button type="button" class="ghost" data-esch="${esc(s.id)}">Edit</button> <button type="button" class="ghost" data-dsch="${esc(s.id)}">Del</button></td></tr>`;
      }).join("")
    }</tbody></table>`;
    el.querySelectorAll("[data-esch]").forEach((btn) => btn.addEventListener("click", () => {
      const s = schList.find((x) => x.id === btn.dataset.esch);
      if (!s) return;
      const dt = normDateISO(s["Exam Date"] ?? s.Date ?? s.date ?? s.examDate ?? "");
      const qpid = normalizeQpid(s["Paper Code"] ?? s.paperCode ?? s.code ?? "");
      const stMeta = qpidMetaMap[qpid] || {};
      const rawCls = s.Class || s.className || s.Course || s.course || stMeta.className || "";
      const semRaw = s.Semester || s.semester || s.Sem || s.sem || stMeta.semester || "";
      container.querySelector("#mcSchId").value = s.id;
      schCodeEl.value = qpid;
      container.querySelector("#mcSchDate").value = dt || activeDate;
      container.querySelector("#mcSchShift").value = normShift(s.Shift ?? s.shift ?? "Morning");
      schClassEl.value = cleanCourseOnly(rawCls);
      schSemEl.value = extractSemNum(semRaw, rawCls);
      schSubEl.value = s.Subject || s.subject || s["Subject Name"] || stMeta.subject || "";
    }));
    el.querySelectorAll("[data-dsch]").forEach((btn) => btn.addEventListener("click", async () => {
      await deleteScheduleItem(btn.dataset.dsch);
      showOk("Schedule deleted.");
    }));
  }
  container.querySelector("#mcClearSchBtn").addEventListener("click", () => {
    container.querySelector("#mcSchForm").reset();
    container.querySelector("#mcSchId").value = "";
  });
  container.querySelector("#mcSchForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const qpid = normalizeQpid(schCodeEl.value);
    const stMeta = qpidMetaMap[qpid] || {};
    const semVal = extractSemNum(schSemEl.value, "") || stMeta.semester || "";
    try {
      await saveScheduleItem({
        id: container.querySelector("#mcSchId").value,
        paperCode: qpid,
        date: container.querySelector("#mcSchDate").value,
        shift: container.querySelector("#mcSchShift").value,
        className: cleanCourseOnly(schClassEl.value) || stMeta.className || "",
        semester: semVal,
        subject: schSubEl.value.trim() || stMeta.subject || "",
        username
      });
      container.querySelector("#mcSchForm").reset();
      container.querySelector("#mcSchId").value = "";
      showOk("Schedule saved.");
    } catch (err) { showErr(err); }
  });

  function renderLocks() {
    container.querySelector("#mcLockFrameText").textContent = `${fmtDate(activeDate)} (${activeShift})`;
    const modWrap = container.querySelector("#mcModLocks");
    modWrap.innerHTML = LOCK_MODULES.map(([k, lbl]) => {
      const locked = Boolean(frameLocks?.[k]?.locked);
      return `<button type="button" class="${locked ? "warn" : "secondary"}" data-ml="${esc(k)}" data-mv="${locked ? "0" : "1"}">${locked ? "🔒" : "🔓"} ${esc(lbl)}</button>`;
    }).join("");
    modWrap.querySelectorAll("[data-ml]").forEach((btn) => btn.addEventListener("click", async () => {
      await saveFrameModuleLock(activeDate, activeShift, btn.dataset.ml, btn.dataset.mv === "1", username);
      showOk("Module lock updated.");
    }));

    const codeWrap = container.querySelector("#mcCodeLocksTable");
    const entries = Object.entries(codeLocks || {});
    if (!entries.length) { codeWrap.innerHTML = "<small>No QPID locks for this frame.</small>"; return; }
    codeWrap.innerHTML = `<table><thead><tr><th>QPID</th><th>Status</th><th>Action</th></tr></thead><tbody>${
      entries.map(([code, obj]) => {
        const locked = Boolean(obj?.locked);
        return `<tr><td><b>${esc(normalizeQpid(code))}</b></td><td>${locked ? "🔒 Locked" : "🔓 Open"}</td><td><button type="button" class="ghost" data-toggle-code="${esc(code)}" data-next="${locked ? "0" : "1"}">${locked ? "Unlock" : "Lock"}</button></td></tr>`;
      }).join("")
    }</tbody></table>`;
    codeWrap.querySelectorAll("[data-toggle-code]").forEach((btn) => btn.addEventListener("click", async () => {
      await saveFrameCodeLock(activeDate, activeShift, btn.dataset.toggleCode, btn.dataset.next === "1", username);
      showOk("QPID lock updated.");
    }));
  }
  container.querySelector("#mcCodeLockForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await saveFrameCodeLock(activeDate, activeShift, container.querySelector("#mcLockCode").value, container.querySelector("#mcLockVal").value === "1", username);
      container.querySelector("#mcCodeLockForm").reset();
      showOk("QPID lock saved.");
    } catch (err) { showErr(err); }
  });

  function bindFrameSubscriptions() {
    unsubLocks?.();
    unsubCodeLocks?.();
    unsubLocks = subscribeFrameLocks(activeDate, activeShift, (d) => { if (!destroyed) { frameLocks = d || {}; renderLocks(); } });
    unsubCodeLocks = subscribeFrameCodeLocks(activeDate, activeShift, (d) => { if (!destroyed) { codeLocks = d || {}; renderLocks(); } });
  }

  unsubRooms = subscribeRoomsMaster((list) => {
    if (destroyed) return;
    const nextCount = (list || []).length;
    if (nextCount > 0 || roomsCount === 0) roomsCount = nextCount;
    pushCounts();
  }, username);

  unsubStaff = subscribeStaff((list) => {
    if (destroyed) return;
    const nextList = list || [];
    if (nextList.length > 0 || staffList.length === 0) staffList = nextList;
    renderStaff();
  });

  unsubSch = subscribeSchedule((list) => {
    if (destroyed) return;
    const nextList = list || [];
    if (nextList.length > 0 || schList.length === 0) {
      schList = sortScheduleRows(nextList);
    }
    renderSchedule();
  });

  bindFrameSubscriptions();
  loadQpidMetaMap();

  const api = {
    setFrame(nextDate, nextShift) {
      activeDate = normDateISO(nextDate) || activeDate;
      activeShift = normShift(nextShift || activeShift);
      bindFrameSubscriptions();
    },
    destroy() {
      destroyed = true;
      [unsubRooms, unsubStaff, unsubSch, unsubLocks, unsubCodeLocks].forEach((fn) => fn?.());
    }
  };
  onFrameChange?.(api);
  return () => api.destroy();
}
