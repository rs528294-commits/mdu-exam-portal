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
  deleteStudentsByFilterToTrash,
  deleteStaffToTrash,
  deleteScheduleToTrash,
  deleteRoomsToTrash,
  listTrashItems,
  restoreTrashItem,
  restoreTrashBatch,
  cleanupDuplicateStudentsToTrash,
  purgeExpiredTrash,
  normalizeQpid
} from "../services/master-control.service.js";
import { normDateISO, normShift } from "../services/center-db.service.js";

const TRASH_CONFIRM_MSG =
  "चेतावनी / Warning:\n" +
  "क्या आप चुना हुआ डेटा हटाना चाहते हैं? हटाया गया डेटा तुरंत सभी मॉड्यूल से छिप जाएगा और 7 दिनों तक Recycle Bin में सुरक्षित रहेगा। 7 दिन बाद यह डेटाबेस से स्थायी रूप से हट जाएगा।\n" +
  "Do you want to delete the selected data? Deleted records will immediately disappear from all portal modules and stay in the Recycle Bin for 7 days, after which they will be permanently deleted from the database.";

function confirmBilingualDelete(extraNote = "") {
  return confirm(extraNote ? `${TRASH_CONFIRM_MSG}\n\n${extraNote}` : TRASH_CONFIRM_MSG);
}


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
  let qpidStudentsMap = {};
  let schShowStrength = false;
  let schModalQpid = "";

  let stPage = 1;
  let stPageSize = "50";
  let stQuery = "";
  let stSortField = ""; // "" = default order
  let stSortDir = "asc"; // "asc" | "desc"
  let stColFilters = {
    course: "",
    paperCode: "",
    rollNo: "",
    semester: "",
    studentName: "",
    subjectName: "",
    type: ""
  };
  let stSlicerOptions = { courses: [], sems: [], qpids: [], types: [] };

  function syncSlicerDropdowns(allRows = []) {
    const courses = [...new Set(allRows.map((r) => String(r.course || "").trim()).filter(Boolean))].sort();
    const sems = [...new Set(allRows.map((r) => String(r.semester || "").trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    const qpids = [...new Set(allRows.map((r) => normalizeQpid(r.paperCode)).filter(Boolean))].sort();
    const types = [...new Set(allRows.map((r) => String(r.type || "").trim()).filter(Boolean))].sort();
    stSlicerOptions = { courses, sems, qpids, types };

    const fillSelect = (selId, placeholder, values, currentVal) => {
      const sel = container.querySelector(selId);
      if (!sel) return;
      sel.innerHTML = `<option value="">${placeholder}</option>` + values.map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join("");
      if (currentVal && values.includes(currentVal)) sel.value = currentVal;
      else sel.value = "";
    };

    fillSelect("#stDelCourse", "All Courses (Slicer)", courses, stColFilters.course);
    fillSelect("#stDelSem", "All Sem", sems, stColFilters.semester);
    fillSelect("#stDelQpid", "All QPID / Code", qpids, stColFilters.paperCode);
    fillSelect("#stDelType", "All Types", types.length ? types : ["Regular", "Reappear"], stColFilters.type);
  }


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
      <div class="row" style="flex-wrap:wrap;gap:8px;">
        <label class="small fw-bold">Centre Statement (.xlsx):
          <input type="file" id="mcStmtFile" accept=".xlsx,.xls" />
        </label>
        <select id="mcStmtType">
          <option value="AUTO">Auto (From Sheet)</option>
          <option value="Regular">Regular Centre Statement</option>
          <option value="Reappear">Re-appear Centre Statement</option>
        </select>
        <button type="button" id="mcUploadStmtBtn" class="secondary">Upload Centre Statement</button>
        <span id="mcStmtStatus" class="small ok"></span>
      </div>
    </div>

    <div class="subtabs">
      <button type="button" class="subtab active" data-sub="staff">Staff &amp; Ben ID</button>
      <button type="button" class="subtab" data-sub="schedule">Exam Schedule</button>
      <button type="button" class="subtab" data-sub="locks">Frame &amp; Code Locks</button>
      <button type="button" class="subtab" data-sub="students">Students</button>
      <button type="button" class="subtab" data-sub="trash">Recycle Bin (7 Days)</button>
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
      <div class="subbox" style="margin-bottom:8px;">
        <details>
          <summary class="small fw-bold" style="cursor:pointer;">Paste Excel Exam Schedule (Copy-Paste Full Table / Single Row)</summary>
          <div style="overflow:auto;margin-top:6px;border:1px solid #cbd5e1;border-radius:6px;background:#f8fafc;">
            <table style="width:100%;font-size:11.5px;border-collapse:collapse;">
              <thead>
                <tr style="background:#1e293b;color:#fff;">
                  <th>Col 1: Paper Code / QPID</th>
                  <th>Col 2: Exam Date (YYYY-MM-DD / DD-MM-YYYY)</th>
                  <th>Col 3: Shift (Morning/Evening)</th>
                  <th>Col 4: Class / Course (Optional)</th>
                  <th>Col 5: Sem (Optional)</th>
                  <th>Col 6: Subject (Optional)</th>
                </tr>
              </thead>
            </table>
          </div>
          <textarea id="schPasteArea" rows="4" placeholder="Excel se schedule rows copy karke yahan Ctrl+V karein..." style="width:100%;margin-top:4px;font-family:monospace;font-size:12px;"></textarea>
          <div class="row" style="margin-top:6px;justify-content:space-between;">
            <button type="button" id="schPasteImportBtn" class="secondary">Import / Update Pasted Schedule</button>
            <span class="small" style="color:#475569;">Blank Class/Sem/Subject students data se auto-fill honge.</span>
          </div>
        </details>
      </div>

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

      <div class="subbox row" style="justify-content:space-between;flex-wrap:wrap;gap:6px;margin-bottom:8px;background:#fff7ed;border-color:#fdba74;">
        <span class="small fw-bold">Schedule Bulk Delete (7-Day Recycle Bin):</span>
        <div class="row" style="flex-wrap:wrap;gap:6px;">
          <button type="button" id="schDelSelectedBtn" class="warn">Delete Selected</button>
          <button type="button" id="schClearAllBtn" class="warn">Clear All Schedule</button>
        </div>
      </div>

      <div class="subbox row" style="justify-content:space-between;flex-wrap:wrap;gap:6px;margin-bottom:8px;">
        <div class="row" style="gap:8px;flex-wrap:wrap;">
          <label class="small fw-bold" style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;">
            <input type="checkbox" id="schShowStrengthChk" />
            Show Strength (Student Count)
          </label>
          <span id="schPendingBadge" class="badge badge-ov">Pending: 0</span>
          <span id="schCompleteBadge" class="badge badge-base">Complete: 0</span>
        </div>
        <span class="small" style="color:#475569;">Date &amp; Shift save karte hi code Pending se Complete mein chala jayega.</span>
      </div>

      <div id="mcSchPendingWrap" class="hidden" style="margin-bottom:12px;">
        <div style="background:#fef2f2;border:1.5px solid #fca5a5;border-radius:8px;padding:10px;">
          <strong style="color:#991b1b;display:block;margin-bottom:6px;">Pending Exam Codes (Date / Shift Missing)</strong>
          <div id="mcSchPendingTable"></div>
        </div>
      </div>

      <div id="mcSchCompleteHeader" style="font-weight:700;margin:6px 0 4px 0;color:#0f172a;">
        Complete Exam Schedule for Question Paper ID Given Below
      </div>
      <div id="mcSchTable"></div>

      <div id="schStudentModal" class="hidden" style="position:fixed;inset:0;background:rgba(15,23,42,0.55);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px;">
        <div style="background:#fff;color:#0f172a;border-radius:10px;max-width:760px;width:100%;max-height:82vh;display:flex;flex-direction:column;box-shadow:0 12px 32px rgba(0,0,0,0.28);overflow:hidden;">
          <div style="padding:10px 14px;background:#1e293b;color:#fff;display:flex;justify-content:space-between;align-items:center;">
            <strong id="schModalTitle">Students for QPID</strong>
            <button type="button" id="schModalCloseBtn" class="ghost" style="color:#fff;border-color:#fff;padding:2px 10px;">Close</button>
          </div>
          <div id="schModalBody" style="padding:12px;overflow:auto;"></div>
        </div>
      </div>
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
      <div class="subbox" style="margin-bottom:8px;">
        <details>
          <summary class="small fw-bold" style="cursor:pointer;">Paste Excel Table (Copy-Paste Full Table / Single Row)</summary>
          <div style="overflow:auto;margin-top:6px;border:1px solid #cbd5e1;border-radius:6px;background:#f8fafc;">
            <table style="width:100%;font-size:11.5px;border-collapse:collapse;">
              <thead>
                <tr style="background:#1e293b;color:#fff;">
                  <th>Col 1: Roll No</th>
                  <th>Col 2: Student Name</th>
                  <th>Col 3: Course</th>
                  <th>Col 4: Sem</th>
                  <th>Col 5: Paper Code</th>
                  <th>Col 6: Subject Name</th>
                  <th>Col 7: Type (Regular/Reappear)</th>
                </tr>
              </thead>
            </table>
          </div>
          <textarea id="stPasteArea" rows="4" placeholder="Excel se seedha table ya row copy karke yahan Ctrl+V karein..." style="width:100%;margin-top:4px;font-family:monospace;font-size:12px;"></textarea>
          <div class="row" style="margin-top:6px;justify-content:space-between;">
            <div class="row">
              <select id="stPasteType">
                <option value="AUTO">Auto Type</option>
                <option value="Regular">Force Regular</option>
                <option value="Reappear">Force Reappear</option>
              </select>
              <button type="button" id="stPasteImportBtn" class="secondary">Import / Update Pasted Data</button>
            </div>
            <span class="small" style="color:#475569;">Existing Roll+QPID par badle hue fields overwrite honge.</span>
          </div>
        </details>
      </div>

      <div class="subbox row" style="justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:8px;">
        <div class="row" style="flex-wrap:wrap;gap:6px;">
          <input id="stSearchInput" placeholder="Search Roll No / QPID / Name / Course" style="min-width:220px;" />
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
          <span id="stLiveFilterBadge" class="badge badge-base">Total: 0</span>
        </div>
        <div class="row" style="flex-wrap:wrap;gap:6px;">
          <button type="button" id="stExportFilteredBtn" class="secondary">Export Filtered (.xlsx)</button>
          <button type="button" id="stExportAllBtn" class="ghost">Export All (.xlsx)</button>
          <button type="button" class="ghost" id="stPrevBtn">◀ Prev</button>
          <span id="stPageInfo" class="small fw-bold">Page 1 / 1</span>
          <button type="button" class="ghost" id="stNextBtn">Next ▶</button>
        </div>
      </div>

      <div class="subbox row" style="justify-content:space-between;flex-wrap:wrap;gap:6px;margin-bottom:8px;background:#fff7ed;border-color:#fdba74;">
        <div class="row" style="flex-wrap:wrap;gap:6px;">
          <span class="small fw-bold">Action Bar (Filter / Delete):</span>
          <select id="stDelCourse" style="min-width:165px;"><option value="">All Courses</option></select>
          <select id="stDelSem" style="min-width:85px;"><option value="">All Sem</option></select>
          <select id="stDelQpid" style="min-width:125px;"><option value="">All QPID</option></select>
          <select id="stDelType"><option value="">All Types</option><option value="Regular">Regular</option><option value="Reappear">Reappear</option></select>
        </div>
        <div class="row" style="flex-wrap:wrap;gap:6px;">
          <button type="button" id="stDelFilteredBtn" class="warn">Delete Filtered</button>
          <button type="button" id="stDelSelectedBtn" class="warn">Delete Selected</button>
          <button type="button" id="stCleanDupBtn" class="secondary">Clean Duplicates (7d Trash)</button>
          <button type="button" id="stClearAllBtn" class="warn">Clear All Students</button>
        </div>
      </div>

      <div id="mcStudentsBox"><small>Open tab to load students...</small></div>
    </div>
    <div class="subpane hidden" data-pane="trash">
      <div class="subbox row" style="justify-content:space-between;margin-bottom:8px;">
        <span class="small fw-bold">
          हटाया गया डेटा तुरंत सभी फ़ंक्शन से बाहर हो जाता है और 7 दिन बाद स्वतः स्थायी रूप से हट जाएगा। / Deleted data is immediately hidden from all functions and auto-deletes permanently after 7 days.
        </span>
        <button type="button" id="trRefreshBtn" class="secondary">Refresh Trash</button>
      </div>
      <div id="mcTrashBox"><small>Open tab to load Recycle Bin...</small></div>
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
      const stByCode = {};
      data.rows.forEach((r) => {
        const code = normalizeQpid(r.paperCode);
        if (!code) return;
        if (!stByCode[code]) stByCode[code] = [];
        stByCode[code].push(r);
      });
      qpidMetaMap = map;
      qpidStudentsMap = stByCode;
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
        const selType = container.querySelector("#mcStmtType")?.value || "AUTO";
        const forcedType = selType === "AUTO" ? "" : selType;
        const res = await uploadCentreStatementRows(rows, username, forcedType);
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
      const hasColFilter = Object.values(stColFilters).some((v) => String(v || "").trim() !== "");
      const isFiltering = Boolean(String(stQuery || "").trim() || hasColFilter);
      const effectivePageSize = isFiltering ? "ALL" : stPageSize;
      const effectivePage = isFiltering ? 1 : stPage;

      const data = await getStudentsPage({ page: effectivePage, pageSize: effectivePageSize, query: stQuery });
      if (destroyed) return;
      const fullMeta = await getStudentsPage({ page: 1, pageSize: "ALL", query: "" }).catch(() => null);
      if (fullMeta?.rows?.length) syncSlicerDropdowns(fullMeta.rows);
      if (destroyed) return;
      stPage = isFiltering ? 1 : data.page;
      if (data.totalAll > 0) onCounts?.({ students: data.totalAll });

      const box = container.querySelector("#mcStudentsBox");
      let rowsView = [...(data.rows || [])];

      // Column-level filters (exact slicer match for course/semester/paperCode/type when chosen from slicer, else includes)
      const colKeys = ["course", "paperCode", "rollNo", "semester", "studentName", "subjectName", "type"];
      const exactCols = new Set(["course", "paperCode", "semester"]);
      rowsView = rowsView.filter((r) =>
        colKeys.every((k) => {
          const fv = String(stColFilters[k] || "").trim();
          if (!fv) return true;
          const rv = String(r[k] || "").trim();
          if (k === "paperCode" && stSlicerOptions.qpids.includes(fv)) {
            return normalizeQpid(rv) === normalizeQpid(fv);
          }
          if (exactCols.has(k) && (stSlicerOptions.courses.includes(fv) || stSlicerOptions.sems.includes(fv))) {
            return rv.toLowerCase() === fv.toLowerCase();
          }
          return rv.toLowerCase().includes(fv.toLowerCase());
        })
      );

      const liveBadge = container.querySelector("#stLiveFilterBadge");
      if (liveBadge) {
        liveBadge.textContent = isFiltering
          ? `Filtered: ${rowsView.length} / ${data.totalAll}`
          : `Total: ${data.totalAll}`;
      }
      if (isFiltering) {
        container.querySelector("#stPageInfo").textContent = `Showing ALL ${rowsView.length} matching records`;
        container.querySelector("#stPrevBtn").disabled = true;
        container.querySelector("#stNextBtn").disabled = true;
      } else {
        container.querySelector("#stPageInfo").textContent =
          `Page ${data.page} / ${data.totalPages} (${data.startIndex}-${data.endIndex} of ${data.totalFiltered})`;
        container.querySelector("#stPrevBtn").disabled = data.page <= 1;
        container.querySelector("#stNextBtn").disabled = data.page >= data.totalPages;
      }

      // Optional sorting only when user explicitly selects a header sort
      if (stSortField) {
        const mult = stSortDir === "desc" ? -1 : 1;
        rowsView.sort((a, b) => {
          const av = String(a[stSortField] ?? "").trim();
          const bv = String(b[stSortField] ?? "").trim();
          const na = Number(av);
          const nb = Number(bv);
          if (Number.isFinite(na) && Number.isFinite(nb) && av !== "" && bv !== "") {
            return (na - nb) * mult;
          }
          return av.localeCompare(bv, undefined, { numeric: true, sensitivity: "base" }) * mult;
        });
      }

      const sortArrow = (field) => {
        if (stSortField !== field) return "⇅";
        return stSortDir === "asc" ? "▲" : "▼";
      };

      const colsMeta = [
        ["course", "Course"],
        ["paperCode", "QPID / Paper Code"],
        ["rollNo", "Roll No"],
        ["semester", "Sem"],
        ["studentName", "Student Name"],
        ["subjectName", "Subject Name"],
        ["type", "Type"]
      ];

      const buildHeaderFilterControl = (field) => {
        if (field === "course") {
          return `<select class="st-col-slicer" data-col="course" style="width:100%;margin-top:4px;padding:2px 4px;font-size:11px;"><option value="">All Courses</option>${
            stSlicerOptions.courses.map((v) => `<option value="${esc(v)}" ${stColFilters.course === v ? "selected" : ""}>${esc(v)}</option>`).join("")
          }</select>`;
        }
        if (field === "semester") {
          return `<select class="st-col-slicer" data-col="semester" style="width:100%;margin-top:4px;padding:2px 4px;font-size:11px;"><option value="">All Sem</option>${
            stSlicerOptions.sems.map((v) => `<option value="${esc(v)}" ${stColFilters.semester === v ? "selected" : ""}>${esc(v)}</option>`).join("")
          }</select>`;
        }
        if (field === "paperCode") {
          return `<select class="st-col-slicer" data-col="paperCode" style="width:100%;margin-top:4px;padding:2px 4px;font-size:11px;"><option value="">All QPID</option>${
            stSlicerOptions.qpids.map((v) => `<option value="${esc(v)}" ${stColFilters.paperCode === v ? "selected" : ""}>${esc(v)}</option>`).join("")
          }</select>`;
        }
        if (field === "type") {
          const tOpts = stSlicerOptions.types.length ? stSlicerOptions.types : ["Regular", "Reappear"];
          return `<select class="st-col-slicer" data-col="type" style="width:100%;margin-top:4px;padding:2px 4px;font-size:11px;"><option value="">All Types</option>${
            tOpts.map((v) => `<option value="${esc(v)}" ${stColFilters.type === v ? "selected" : ""}>${esc(v)}</option>`).join("")
          }</select>`;
        }
        return `<input type="text" class="st-col-filter" data-col="${field}" value="${esc(stColFilters[field] || "")}" placeholder="Filter..." style="width:100%;margin-top:4px;padding:2px 4px;font-size:11px;" />`;
      };

      const headerCells = colsMeta.map(([field, label]) => `
        <th>
          <div style="display:flex;align-items:center;gap:4px;justify-content:space-between;">
            <span>${esc(label)}</span>
            <button type="button" class="ghost st-sort-btn" data-sort="${field}" style="padding:1px 5px;font-size:11px;" title="Sort Asc/Desc">${sortArrow(field)}</button>
          </div>
          ${buildHeaderFilterControl(field)}
        </th>
      `).join("");

      const bodyHtml = rowsView.length
        ? rowsView.map((r) => `<tr>
            <td><input type="checkbox" class="st-chk" data-key="${esc(r.recordKey)}" /></td>
            <td>${esc(r.course)}</td><td><b>${esc(r.paperCode)}</b></td><td>${esc(r.rollNo)}</td>
            <td>${esc(r.semester)}</td><td>${esc(r.studentName)}</td><td>${esc(r.subjectName)}</td><td>${esc(r.type)}</td>
          </tr>`).join("")
        : `<tr><td colspan="8" style="text-align:center;padding:12px;">No matching students for column filter.</td></tr>`;

      box.innerHTML = `
        <div class="row" style="justify-content:space-between;margin-bottom:6px;">
          <span class="small">
            ${stSortField ? `Sorted by <b>${esc(stSortField)}</b> (${stSortDir.toUpperCase()})` : "Order: <b>Default</b>"}
          </span>
          <button type="button" class="ghost" id="stResetSortFilterBtn">Reset Sort &amp; Filters</button>
        </div>
        <table><thead><tr><th><input type="checkbox" id="stSelectAll" /></th>${headerCells}</tr></thead><tbody>${bodyHtml}</tbody></table>
      `;

      const selAll = box.querySelector("#stSelectAll");
      selAll?.addEventListener("change", () => {
        box.querySelectorAll(".st-chk").forEach((c) => { c.checked = selAll.checked; });
      });

      box.querySelectorAll(".st-sort-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const field = btn.dataset.sort;
          if (stSortField !== field) {
            stSortField = field;
            stSortDir = "asc";
          } else if (stSortDir === "asc") {
            stSortDir = "desc";
          } else {
            // 3rd click returns to default order
            stSortField = "";
            stSortDir = "asc";
          }
          loadStudentsTable();
        });
      });

      box.querySelectorAll(".st-col-filter").forEach((inp) => {
        inp.addEventListener("input", () => {
          stColFilters[inp.dataset.col] = inp.value;
          loadStudentsTable();
        });
      });
      box.querySelectorAll(".st-col-slicer").forEach((sel) => {
        sel.addEventListener("change", () => {
          stColFilters[sel.dataset.col] = sel.value;
          syncSlicerDropdowns(data.rows || []);
          loadStudentsTable();
        });
      });

      box.querySelector("#stResetSortFilterBtn")?.addEventListener("click", () => {
        stSortField = "";
        stSortDir = "asc";
        stColFilters = {
          course: "",
          paperCode: "",
          rollNo: "",
          semester: "",
          studentName: "",
          subjectName: "",
          type: ""
        };
        loadStudentsTable();
      });
    } catch (e) { showErr(e); }
  }

  
  ["#stDelCourse", "#stDelSem", "#stDelQpid", "#stDelType"].forEach((selId) => {
    container.querySelector(selId)?.addEventListener("change", (e) => {
      const val = e.target.value || "";
      if (selId === "#stDelCourse") stColFilters.course = val;
      if (selId === "#stDelSem") stColFilters.semester = val;
      if (selId === "#stDelQpid") stColFilters.paperCode = val;
      if (selId === "#stDelType") stColFilters.type = val;
      stPage = 1;
      loadStudentsTable();
    });
  });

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

  
  function parsePastedStatementText(rawTxt) {
    const lines = String(rawTxt || "").split(/\r?\n/).map((l) => l.replace(/\r$/, "")).filter((l) => l.trim() !== "");
    if (!lines.length) return [];
    const splitLine = (l) => l.includes("\t") ? l.split("\t").map((c) => c.trim()) : l.split(",").map((c) => c.trim());
    const firstCols = splitLine(lines[0]).map((c) => c.toLowerCase().replace(/[^a-z0-9]/g, ""));
    const hasHeader = firstCols.some((c) => ["rollno", "studentname", "coursename", "qpid1", "papercode", "examtypename"].includes(c));

    if (hasHeader) {
      const headers = splitLine(lines[0]);
      return lines.slice(1).map((line) => {
        const cols = splitLine(line);
        const obj = {};
        headers.forEach((h, idx) => { if (h) obj[h] = cols[idx] ?? ""; });
        return obj;
      });
    }

    return lines.map((line) => {
      const cols = splitLine(line);
      // 14-col ASPxGridView format: Exam Type Name, roll_no, Student Name, Father Name, Gender, Course Name, Sem/Semester, Centre Code, Centre Name, Subject Code, Subject Name, QPID1, QPID2, QPID3
      if (cols.length >= 11 && (/regular|reappear/i.test(cols[0]) || /^\d{5,}$/.test(cols[1]))) {
        return {
          "Exam Type Name": cols[0] || "",
          "roll_no": cols[1] || "",
          "Student Name": cols[2] || "",
          "Course Name": cols[5] || "",
          "Semester": cols[6] || "",
          "Subject Name": cols[10] || "",
          "QPID1": cols[11] || "",
          "QPID2": cols[12] || "",
          "QPID3": cols[13] || ""
        };
      }
      // Simple 7-col format
      return {
        "Roll No": cols[0] || "",
        "Student Name": cols[1] || "",
        "Course": cols[2] || "",
        "Semester": cols[3] || "",
        "Paper Code": cols[4] || "",
        "Subject Name": cols[5] || "",
        "Type": cols[6] || ""
      };
    });
  }

  container.querySelector("#stPasteImportBtn")?.addEventListener("click", async () => {
    const rawTxt = (container.querySelector("#stPasteArea")?.value || "").trim();
    if (!rawTxt) return showErr("Pehle Excel table ya row paste karein.");
    const rows = parsePastedStatementText(rawTxt);
    if (!rows.length) return showErr("Paste kiya hua data valid nahi mila.");
    const selType = container.querySelector("#stPasteType")?.value || "AUTO";
    const res = await uploadCentreStatementRows(rows, username, selType === "AUTO" ? "" : selType);
    container.querySelector("#stPasteArea").value = "";
    showOk(`Pasted import: +${res.added}, Updated ${res.filledBlanks}, Skipped ${res.skipped}`);
    await loadQpidMetaMap();
    await loadStudentsTable();
  });

  container.querySelector("#stDelSelectedBtn")?.addEventListener("click", async () => {
    const keys = [...container.querySelectorAll(".st-chk:checked")].map((c) => c.dataset.key).filter(Boolean);
    if (!keys.length) return showErr("Pehle student rows select karein.");
    if (!confirmBilingualDelete(`Selected students: ${keys.length}`)) return;
    const moved = await deleteStudentsByFilterToTrash({ keys });
    showOk(`${moved} student records moved to 7-day Recycle Bin.`);
    await loadQpidMetaMap();
    await loadStudentsTable();
  });

  container.querySelector("#stDelFilteredBtn")?.addEventListener("click", async () => {
    const qpid = container.querySelector("#stDelQpid")?.value || "";
    const course = container.querySelector("#stDelCourse")?.value || "";
    const sem = container.querySelector("#stDelSem")?.value || "";
    const examType = container.querySelector("#stDelType")?.value || "";
    if (!qpid && !course && !sem && !examType) return showErr("Kam se kam ek filter bharein.");
    if (!confirmBilingualDelete(`Filter: QPID=${qpid || "*"}, Course=${course || "*"}, Sem=${sem || "*"}, Type=${examType || "*"}`)) return;
    const moved = await deleteStudentsByFilterToTrash({ qpid, course, sem, examType });
    showOk(`${moved} filtered student records moved to 7-day Recycle Bin.`);
    await loadQpidMetaMap();
    await loadStudentsTable();
  });

  container.querySelector("#stClearAllBtn")?.addEventListener("click", async () => {
    if (!confirmBilingualDelete("ALL student records will be moved to Recycle Bin.")) return;
    const moved = await deleteStudentsByFilterToTrash({ clearAll: true });
    showOk(`${moved} student records moved to 7-day Recycle Bin.`);
    await loadQpidMetaMap();
    await loadStudentsTable();
  });

  container.querySelector("#stCleanDupBtn")?.addEventListener("click", async () => {
    if (!confirmBilingualDelete("Duplicate student entries (same Roll No + QPID + Type) will be moved to 7-day Recycle Bin with reason: duplicate_entry.")) return;
    const moved = await cleanupDuplicateStudentsToTrash();
    showOk(`${moved} duplicate student records moved to 7-day Recycle Bin (reason: duplicate_entry).`);
    await loadQpidMetaMap();
    await loadStudentsTable();
  });

  async function loadTrashTable() {
    const box = container.querySelector("#mcTrashBox");
    if (!box) return;
    try {
      const items = await listTrashItems("");
      if (!items.length) { box.innerHTML = "<small>Recycle Bin is empty (7-day retention).</small>"; return; }

      const batches = new Map();
      items.forEach((it) => {
        const bKey = `${it.section}__${it.batchId || "manual"}`;
        if (!batches.has(bKey)) {
          batches.set(bKey, {
            section: it.section,
            batchId: it.batchId || "manual",
            reason: it.reason || "manual_delete",
            deletedAt: it.deletedAt || "",
            expiresAt: it.expiresAt || "",
            entries: []
          });
        }
        batches.get(bKey).entries.push(it);
      });

      box.innerHTML = Array.from(batches.values()).map((b) => {
        const reasonLbl = b.reason === "duplicate_entry" ? "Duplicate Entry" : "Manual Delete";
        const rowsHtml = b.entries.map((it) => {
          const roll = it.data?.["Roll No"] || it.data?.Name || it.data?.roomName || it.data?.["Paper Code"] || it.id;
          const qpid = it.data?.["Paper Code"] || "";
          return `<tr>
            <td><b>${esc(roll)}</b></td>
            <td>${esc(qpid)}</td>
            <td>${esc(String(it.deletedAt || "").slice(0, 16).replace("T", " "))}</td>
            <td><button type="button" class="ghost" data-restore-sec="${esc(it.section)}" data-restore-key="${esc(it.trashKey)}">Restore One</button></td>
          </tr>`;
        }).join("");

        return `
          <details class="subbox" style="margin-bottom:8px;">
            <summary style="cursor:pointer;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
              <span>
                <b>${esc(b.section)}</b> • <span class="badge badge-ov">${esc(reasonLbl)}</span> • <b>${b.entries.length}</b> records • Auto-Delete: ${esc(String(b.expiresAt || "").slice(0, 10))}
              </span>
              <button type="button" class="secondary tr-restore-batch" data-sec="${esc(b.section)}" data-batch="${esc(b.batchId)}">Restore Entire Batch (${b.entries.length})</button>
            </summary>
            <div style="margin-top:8px;">
              <table><thead><tr><th>Record / Roll</th><th>QPID</th><th>Deleted At</th><th>Action</th></tr></thead><tbody>${rowsHtml}</tbody></table>
            </div>
          </details>
        `;
      }).join("");

      box.querySelectorAll(".tr-restore-batch").forEach((btn) => btn.addEventListener("click", async (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const cnt = await restoreTrashBatch(btn.dataset.sec, btn.dataset.batch);
        showOk(`${cnt} records restored from batch.`);
        await loadTrashTable();
        await loadQpidMetaMap();
      }));

      box.querySelectorAll("[data-restore-key]").forEach((btn) => btn.addEventListener("click", async () => {
        await restoreTrashItem(btn.dataset.restoreSec, btn.dataset.restoreKey);
        showOk("Single record restored.");
        await loadTrashTable();
        await loadQpidMetaMap();
      }));
    } catch (e) { showErr(e); }
  }
  container.querySelector("#trRefreshBtn")?.addEventListener("click", loadTrashTable);

  container.querySelectorAll(".subtab").forEach((btn) => {
    btn.addEventListener("click", async () => {
      container.querySelectorAll(".subtab").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const sub = btn.dataset.sub;
      container.querySelectorAll(".subpane").forEach((p) => p.classList.toggle("hidden", p.dataset.pane !== sub));
      if (sub === "students") await loadStudentsTable();
      if (sub === "trash") await loadTrashTable();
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
      if (!confirmBilingualDelete()) return;
      await deleteStaffToTrash([btn.dataset.ds]);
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
    const pendingWrap = container.querySelector("#mcSchPendingWrap");
    const pendingEl = container.querySelector("#mcSchPendingTable");
    const pendingBadge = container.querySelector("#schPendingBadge");
    const completeBadge = container.querySelector("#schCompleteBadge");
    const el = container.querySelector("#mcSchTable");

    // Determine which unique QPIDs from student master already have a valid Date + Shift in schedule
    const scheduledSet = new Set();
    const completeList = [];
    (schList || []).forEach((s) => {
      const dt = normDateISO(s["Exam Date"] ?? s.Date ?? s.date ?? s.examDate ?? "");
      const qpid = normalizeQpid(s["Paper Code"] ?? s.paperCode ?? s.code ?? "");
      if (qpid && dt) {
        scheduledSet.add(qpid);
        completeList.push(s);
      }
    });

    const pendingCodes = Object.keys(qpidMetaMap || {})
      .map((c) => normalizeQpid(c))
      .filter((c) => c && !scheduledSet.has(c))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

    if (pendingBadge) pendingBadge.textContent = `Pending: ${pendingCodes.length}`;
    if (completeBadge) completeBadge.textContent = `Complete: ${completeList.length}`;

    if (pendingWrap && pendingEl) {
      if (!pendingCodes.length) {
        pendingWrap.classList.add("hidden");
        pendingEl.innerHTML = "";
      } else {
        pendingWrap.classList.remove("hidden");
        const strHead = schShowStrength ? "<th>Strength</th>" : "";
        pendingEl.innerHTML = `<table><thead><tr><th>QPID / Code</th>${strHead}<th>Class</th><th>Sem</th><th>Subject</th><th>Date</th><th>Shift</th><th>Action</th></tr></thead><tbody>${
          pendingCodes.map((qpid) => {
            const stMeta = qpidMetaMap[qpid] || {};
            const cnt = (qpidStudentsMap[qpid] || []).length;
            const cls = cleanCourseOnly(stMeta.className || "") || "-";
            const sem = extractSemNum(stMeta.semester || "", stMeta.className || "") || "-";
            const sub = stMeta.subject || "-";
            const strTd = schShowStrength ? `<td><b>${cnt}</b></td>` : "";
            return `<tr>
              <td><b>${esc(qpid)}</b> <button type="button" class="ghost sch-view-st" data-qpid="${esc(qpid)}" style="padding:1px 6px;font-size:11px;margin-left:4px;">Students</button></td>
              ${strTd}
              <td>${esc(cls)}</td>
              <td>${esc(sem)}</td>
              <td>${esc(sub)}</td>
              <td><input type="date" class="sch-pend-date" data-qpid="${esc(qpid)}" style="padding:2px 4px;font-size:12px;" /></td>
              <td>
                <select class="sch-pend-shift" data-qpid="${esc(qpid)}" style="padding:2px 4px;font-size:12px;">
                  <option value="Morning">Morning</option>
                  <option value="Evening">Evening</option>
                </select>
              </td>
              <td><button type="button" class="secondary sch-pend-save" data-qpid="${esc(qpid)}" style="padding:2px 8px;font-size:12px;">Save</button></td>
            </tr>`;
          }).join("")
        }</tbody></table>`;

        pendingEl.querySelectorAll(".sch-view-st").forEach((btn) => {
          btn.addEventListener("click", () => openSchStudentModal(btn.dataset.qpid));
        });

        pendingEl.querySelectorAll(".sch-pend-save").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const qpid = btn.dataset.qpid;
            const dt = pendingEl.querySelector(`.sch-pend-date[data-qpid="${CSS.escape(qpid)}"]`)?.value || "";
            const sh = pendingEl.querySelector(`.sch-pend-shift[data-qpid="${CSS.escape(qpid)}"]`)?.value || "Morning";
            if (!dt) return showErr(`QPID ${qpid} ke liye Exam Date select karein.`);
            const stMeta = qpidMetaMap[qpid] || {};
            try {
              await saveScheduleItem({
                id: "",
                paperCode: qpid,
                date: dt,
                shift: normShift(sh),
                className: cleanCourseOnly(stMeta.className || ""),
                semester: extractSemNum(stMeta.semester || "", stMeta.className || ""),
                subject: stMeta.subject || "",
                username
              });
              showOk(`QPID ${qpid} (${fmtDate(dt)} - ${sh}) Complete Schedule mein save ho gaya.`);
            } catch (err) { showErr(err); }
          });
        });
      }
    }

    if (!completeList.length) { el.innerHTML = "<small>No complete schedule rows yet.</small>"; return; }
    const sortedList = sortScheduleRows(completeList);
    const strHeadMain = schShowStrength ? "<th>Strength</th>" : "";
    el.innerHTML = `<table><thead><tr><th><input type="checkbox" id="schSelectAll" /></th><th>QPID / Code</th>${strHeadMain}<th>Date</th><th>Shift</th><th>Class</th><th>Sem</th><th>Subject</th><th>Actions</th></tr></thead><tbody>${
      sortedList.map((s) => {
        const dt = normDateISO(s["Exam Date"] ?? s.Date ?? s.date ?? s.examDate ?? "");
        const qpid = normalizeQpid(s["Paper Code"] ?? s.paperCode ?? s.code ?? "");
        const stMeta = qpidMetaMap[qpid] || {};
        const cnt = (qpidStudentsMap[qpid] || []).length;
        const rawCls = s.Class || s.className || s.Course || s.course || stMeta.className || "";
        const semRaw = s.Semester || s.semester || s.Sem || s.sem || stMeta.semester || "";
        const cls = cleanCourseOnly(rawCls) || "-";
        const sem = extractSemNum(semRaw, rawCls) || "-";
        const sub = s.Subject || s.subject || s["Subject Name"] || stMeta.subject || "-";
        const sh = normShift(s.Shift ?? s.shift ?? "Morning");
        const strTd = schShowStrength ? `<td><b>${cnt}</b></td>` : "";
        return `<tr><td><input type="checkbox" class="sch-chk" data-id="${esc(s.id)}" /></td><td><b>${esc(qpid)}</b> <button type="button" class="ghost sch-view-st-main" data-qpid="${esc(qpid)}" style="padding:1px 6px;font-size:11px;margin-left:4px;">Students</button></td>${strTd}<td>${esc(fmtDate(dt))}</td><td>${esc(sh)}</td><td>${esc(cls)}</td><td>${esc(sem)}</td><td>${esc(sub)}</td><td><button type="button" class="ghost" data-esch="${esc(s.id)}">Edit</button> <button type="button" class="ghost" data-dsch="${esc(s.id)}">Del</button></td></tr>`;
      }).join("")
    }</tbody></table>`;
    el.querySelectorAll(".sch-view-st-main").forEach((btn) => {
      btn.addEventListener("click", () => openSchStudentModal(btn.dataset.qpid));
    });
    const schSelAll = el.querySelector("#schSelectAll");
    schSelAll?.addEventListener("change", () => {
      el.querySelectorAll(".sch-chk").forEach((c) => { c.checked = schSelAll.checked; });
    });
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
      if (!confirmBilingualDelete()) return;
      await deleteScheduleToTrash([btn.dataset.dsch]);
      showOk("Schedule deleted.");
    }));
  }
  container.querySelector("#schShowStrengthChk")?.addEventListener("change", (e) => {
    schShowStrength = Boolean(e.target.checked);
    renderSchedule();
  });

  const closeSchModal = () => {
    schModalQpid = "";
    container.querySelector("#schStudentModal")?.classList.add("hidden");
  };
  container.querySelector("#schModalCloseBtn")?.addEventListener("click", closeSchModal);
  container.querySelector("#schStudentModal")?.addEventListener("click", (e) => {
    if (e.target.id === "schStudentModal") closeSchModal();
  });

  function openSchStudentModal(qpid) {
    const code = normalizeQpid(qpid);
    const list = qpidStudentsMap[code] || [];
    schModalQpid = code;
    const modal = container.querySelector("#schStudentModal");
    const title = container.querySelector("#schModalTitle");
    const body = container.querySelector("#schModalBody");
    if (!modal || !title || !body) return;
    title.textContent = `Students for QPID ${code} (${list.length})`;
    if (!list.length) {
      body.innerHTML = `<div class="small">No students found for QPID ${esc(code)}.</div>`;
    } else {
      body.innerHTML = `<table><thead><tr><th>Sr.</th><th>Roll No</th><th>Student Name</th><th>Course</th><th>Sem</th><th>Subject</th><th>Type</th></tr></thead><tbody>${
        list.map((r, idx) => `<tr>
          <td>${idx + 1}</td>
          <td><b>${esc(r.rollNo)}</b></td>
          <td>${esc(r.studentName)}</td>
          <td>${esc(r.course)}</td>
          <td>${esc(r.semester)}</td>
          <td>${esc(r.subjectName)}</td>
          <td>${esc(r.type)}</td>
        </tr>`).join("")
      }</tbody></table>`;
    }
    modal.classList.remove("hidden");
  }

  container.querySelector("#mcClearSchBtn").addEventListener("click", () => {
    container.querySelector("#mcSchForm").reset();
    container.querySelector("#mcSchId").value = "";
  });

  container.querySelector("#schDelSelectedBtn")?.addEventListener("click", async () => {
    const ids = [...container.querySelectorAll(".sch-chk:checked")].map((c) => c.dataset.id).filter(Boolean);
    if (!ids.length) return showErr("Pehle schedule rows select karein.");
    if (!confirmBilingualDelete(`Selected schedule rows: ${ids.length}`)) return;
    try {
      const moved = await deleteScheduleToTrash(ids);
      showOk(`${moved} schedule records moved to 7-day Recycle Bin.`);
    } catch (err) { showErr(err); }
  });

  container.querySelector("#schClearAllBtn")?.addEventListener("click", async () => {
    const ids = (schList || []).map((s) => s.id).filter(Boolean);
    if (!ids.length) return showErr("Delete karne ke liye koi schedule record nahi hai.");
    if (!confirmBilingualDelete(`ALL schedule records (${ids.length}) will be moved to Recycle Bin.`)) return;
    try {
      const moved = await deleteScheduleToTrash(ids);
      showOk(`${moved} schedule records moved to 7-day Recycle Bin.`);
    } catch (err) { showErr(err); }
  });

  container.querySelector("#schPasteImportBtn")?.addEventListener("click", async () => {
    const rawTxt = (container.querySelector("#schPasteArea")?.value || "").trim();
    if (!rawTxt) return showErr("Pehle Excel schedule rows paste karein.");
    const lines = rawTxt.split(/\r?\n/).map((l) => l.replace(/\r$/, "")).filter((l) => l.trim() !== "");
    if (!lines.length) return showErr("Paste kiya hua schedule data valid nahi mila.");
    const splitLine = (l) => l.includes("\t") ? l.split("\t").map((c) => c.trim()) : l.split(",").map((c) => c.trim());
    const firstCols = splitLine(lines[0]).map((c) => c.toLowerCase().replace(/[^a-z0-9]/g, ""));
    const hasHeader = firstCols.some((c) => ["papercode", "qpid", "examdate", "date", "shift"].includes(c));

    const dataRows = hasHeader
      ? lines.slice(1).map((line) => {
          const cols = splitLine(line);
          const obj = {};
          splitLine(lines[0]).forEach((h, idx) => { if (h) obj[h] = cols[idx] ?? ""; });
          return {
            paperCode: obj["Paper Code"] ?? obj.paperCode ?? obj.QPID ?? obj.qpid ?? obj.Code ?? obj.code ?? cols[0] ?? "",
            date: obj["Exam Date"] ?? obj.examDate ?? obj.Date ?? obj.date ?? cols[1] ?? "",
            shift: obj.Shift ?? obj.shift ?? cols[2] ?? "Morning",
            className: obj.Class ?? obj.className ?? obj.Course ?? obj.course ?? cols[3] ?? "",
            semester: obj.Semester ?? obj.semester ?? obj.Sem ?? obj.sem ?? cols[4] ?? "",
            subject: obj.Subject ?? obj.subject ?? obj["Subject Name"] ?? cols[5] ?? ""
          };
        })
      : lines.map((line) => {
          const cols = splitLine(line);
          return {
            paperCode: cols[0] || "",
            date: cols[1] || "",
            shift: cols[2] || "Morning",
            className: cols[3] || "",
            semester: cols[4] || "",
            subject: cols[5] || ""
          };
        });

    let saved = 0, skipped = 0;
    try {
      for (const row of dataRows) {
        const qpid = normalizeQpid(row.paperCode);
        const dt = normDateISO(row.date);
        if (!qpid || !dt) { skipped++; continue; }
        const stMeta = qpidMetaMap[qpid] || {};
        await saveScheduleItem({
          id: "",
          paperCode: qpid,
          date: dt,
          shift: normShift(row.shift || "Morning"),
          className: cleanCourseOnly(row.className) || stMeta.className || "",
          semester: extractSemNum(row.semester, row.className) || stMeta.semester || "",
          subject: String(row.subject || "").trim() || stMeta.subject || "",
          username
        });
        saved++;
      }
      container.querySelector("#schPasteArea").value = "";
      showOk(`Schedule paste complete: ${saved} saved/updated, ${skipped} skipped.`);
    } catch (err) { showErr(err); }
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
  purgeExpiredTrash().catch(() => 0);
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
