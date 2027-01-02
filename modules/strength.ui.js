import { ref, get, onValue } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { rtdb } from "../config/firebase-config.js";

function esc(v) {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function normDateISO(val) {
  if (!val && val !== 0) return "";
  const s = String(val).trim();
  if (/^\d{4}[-/]\d{2}[-/]\d{2}/.test(s)) return s.slice(0, 10).replace(/\//g, "-");
  const m = s.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : s.slice(0, 10);
}

function normShift(val) {
  const s = String(val || "Morning").trim().toLowerCase();
  return s.includes("even") || s === "e" ? "Evening" : "Morning";
}

function normCode(val) {
  return String(val ?? "").replace(/\.0$/, "").replace(/[^0-9a-zA-Z_-]/g, "").trim();
}

function normUser(u) {
  return String(u || "pawan").trim().toLowerCase();
}

function fmtDate(iso) {
  const p = String(iso || "").split("-");
  return p.length === 3 && p[0].length === 4 ? `${p[2]}-${p[1]}-${p[0]}` : iso || "";
}

function extractScheduleEntries(raw, targetUser) {
  const out = [];
  if (!raw || typeof raw !== "object") return out;
  const tUser = normUser(targetUser);

  const pushEntry = (item) => {
    if (!item || typeof item !== "object") return;
    const u = normUser(item.Username ?? item.username ?? "");
    if (u && tUser && u !== "undefined" && u !== tUser) return;
    const code = normCode(item["Paper Code"] ?? item.paperCode ?? item.code ?? "");
    const dt = normDateISO(item["Exam Date"] ?? item.examDate ?? item.Date ?? item.date ?? "");
    const shift = normShift(item.Shift ?? item.shift ?? "Morning");
    if (!code || !dt) return;
    out.push({
      code,
      date: dt,
      shift,
      course: String(item.Class ?? item.Course ?? item.course ?? "").trim(),
      subject: String(item.Subject ?? item.subject ?? "").trim()
    });
  };

  if (Array.isArray(raw)) {
    raw.forEach(pushEntry);
  } else {
    Object.values(raw).forEach((val) => {
      if (!val || typeof val !== "object") return;
      if (val["Paper Code"] !== undefined || val.paperCode !== undefined || val.code !== undefined) {
        pushEntry(val);
      } else {
        Object.values(val).forEach(pushEntry);
      }
    });
  }
  return out;
}

function extractStudentRows(raw, targetUser) {
  const rows = [];
  if (!raw || typeof raw !== "object") return rows;
  const tUser = normUser(targetUser);

  const pushStudent = (s) => {
    if (!s || typeof s !== "object") return;
    const u = normUser(s.Username ?? s.username ?? "");
    if (u && tUser && u !== "undefined" && u !== tUser) return;

    const roll = String(s["Roll No"] ?? s.rollNo ?? s.roll ?? s.ExamRollNo ?? "").trim();
    const course = String(s.Course ?? s.course ?? s.ProgrammeName ?? "-").trim() || "-";
    const sem = String(s.Semester ?? s.Sem ?? s.sem ?? "-").trim() || "-";
    const subject = String(s["Subject Name"] ?? s.Subject ?? s.subject ?? "-").trim() || "-";
    const rawCodes = s["Paper Code"] ?? s.paperCode ?? s.code ?? s.QPIDList ?? "";

    const codes = Array.isArray(rawCodes)
      ? rawCodes.map(normCode).filter(Boolean)
      : String(rawCodes || "").split(/[\s,/_]+/).map(normCode).filter(Boolean);

    if (!codes.length) return;
    codes.forEach((code) => {
      rows.push({ roll, code, course, sem, subject });
    });
  };

  if (Array.isArray(raw)) {
    raw.forEach(pushStudent);
  } else {
    Object.values(raw).forEach((val) => {
      if (!val || typeof val !== "object") return;
      if (val.records && Array.isArray(val.records)) val.records.forEach(pushStudent);
      else pushStudent(val);
    });
  }
  return rows;
}

export function mountStrengthModule(container, ctx = {}) {
  const prof = window.mduPortal?.getProfile?.() || {};
  const centreCode = String(ctx.centreCode || prof.centreCode || "819").trim();
  const userKey = normUser(ctx.username || prof.username || "pawan");
  const rangeStorageKey = `mdu_cons_range_${centreCode}_${userKey}`;

  let cachedReport = null;
  let destroyed = false;
  let genTimer = null;
  const unsubs = [];

  container.innerHTML = `
    <style>
      .cons-sheet { background: #fff; color: #000; border: 1.5px solid #000; padding: 14px 16px; font-family: Arial, sans-serif; }
      .cons-sheet table { width: 100%; border-collapse: collapse; font-size: 12.5px; text-align: center; }
      .cons-sheet th, .cons-sheet td { border: 1px solid #000; padding: 5px 6px; }
    </style>

    <div class="subbox row" style="justify-content:space-between;">
      <div class="row">
        <h3 style="margin:0;">6. Consolidated Strength</h3>
        <span class="badge badge-base">Centre ${esc(centreCode)}</span>
      </div>
      <span id="consTotalBadge" class="badge badge-base">Grand Total: 0</span>
    </div>

    <div id="consErr" class="err"></div>
    <div id="consOk" class="ok"></div>

    <div class="subbox">
      <div class="row">
        <label class="small fw-bold">From: <input id="consFromDate" type="date" /></label>
        <label class="small fw-bold">To: <input id="consToDate" type="date" /></label>
        <select id="consShiftFilter">
          <option value="ALL" selected>All Shifts (Morning + Evening)</option>
          <option value="Morning">Morning Shift Only</option>
          <option value="Evening">Evening Shift Only</option>
        </select>
        <button type="button" id="consGenBtn" class="secondary">Generate Statement</button>
        <button type="button" id="consPrintBtn" class="ghost">Print / Save PDF</button>
        <button type="button" id="consExcelBtn">Export Excel (.xlsx)</button>
      </div>
    </div>

    <div id="consArea" class="cons-sheet" style="margin-top:12px;">
      <div class="small" style="text-align:center;color:#64748b;padding:16px;">
        From Date aur To Date choose karke <b>Generate Statement</b> par click karein.
      </div>
    </div>
  `;

  const fromEl = container.querySelector("#consFromDate");
  const toEl = container.querySelector("#consToDate");
  const shiftEl = container.querySelector("#consShiftFilter");
  const areaEl = container.querySelector("#consArea");
  const totalBadge = container.querySelector("#consTotalBadge");

  const setErr = (m) => {
    container.querySelector("#consErr").textContent = m || "";
    if (m) container.querySelector("#consOk").textContent = "";
  };
  const setOk = (m) => {
    container.querySelector("#consOk").textContent = m || "";
    if (m) container.querySelector("#consErr").textContent = "";
  };

  function saveRangeLocal() {
    try {
      localStorage.setItem(rangeStorageKey, JSON.stringify({
        fromDate: normDateISO(fromEl.value),
        toDate: normDateISO(toEl.value),
        shift: shiftEl.value || "ALL"
      }));
    } catch (_) {}
  }

  function restoreRangeLocal() {
    try {
      const raw = localStorage.getItem(rangeStorageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.fromDate) fromEl.value = normDateISO(parsed.fromDate);
        if (parsed?.toDate) toEl.value = normDateISO(parsed.toDate);
        if (parsed?.shift) shiftEl.value = parsed.shift;
      }
    } catch (_) {}
    if (!fromEl.value) fromEl.value = "2026-12-11";
    if (!toEl.value) toEl.value = "2026-12-26";
  }

  function mergeSchedules(examRaw, schedRaw) {
    const e1 = examRaw ? extractScheduleEntries(examRaw, userKey) : [];
    const e2 = schedRaw ? extractScheduleEntries(schedRaw, userKey) : [];
    let merged = [...e1, ...e2];
    if (!merged.length) {
      const f1 = examRaw ? extractScheduleEntries(examRaw, "") : [];
      const f2 = schedRaw ? extractScheduleEntries(schedRaw, "") : [];
      merged = [...f1, ...f2];
    }
    const map = new Map();
    merged.forEach((item) => {
      const key = `${item.date}||${item.shift}||${item.code}`;
      const prev = map.get(key);
      map.set(key, {
        ...(prev || {}),
        ...item,
        course: item.course || prev?.course || "",
        subject: item.subject || prev?.subject || ""
      });
    });
    return [...map.values()];
  }

  async function readScheduleAndStudents() {
    const [examSnap, schedSnap, stSnap, stMasterSnap, cutListSnap, memoSnap, seatingSnap] = await Promise.all([
      get(ref(rtdb, `centers/${centreCode}/examSchedule`)).catch(() => null),
      get(ref(rtdb, `centers/${centreCode}/schedule`)).catch(() => null),
      get(ref(rtdb, `centers/${centreCode}/students`)).catch(() => null),
      get(ref(rtdb, `centers/${centreCode}/studentMaster`)).catch(() => null),
      get(ref(rtdb, `centers/${centreCode}/cutList`)).catch(() => null),
      get(ref(rtdb, `centers/${centreCode}/memoStates`)).catch(() => null),
      get(ref(rtdb, `centers/${centreCode}/seatings`)).catch(() => null)
    ]);

    const schedules = mergeSchedules(
      examSnap?.exists() ? examSnap.val() : null,
      schedSnap?.exists() ? schedSnap.val() : null
    );

    let studentRows = [];
    for (const snap of [stSnap, stMasterSnap, cutListSnap]) {
      if (!snap?.exists()) continue;
      studentRows = extractStudentRows(snap.val(), userKey);
      if (!studentRows.length) studentRows = extractStudentRows(snap.val(), "");
      if (studentRows.length) break;
    }

    const studentsByCode = {};
    studentRows.forEach((row) => {
      if (!studentsByCode[row.code]) studentsByCode[row.code] = {};
      const comboKey = `${row.course}||${row.sem}||${row.subject}`;
      if (!studentsByCode[row.code][comboKey]) {
        studentsByCode[row.code][comboKey] = {
          course: row.course,
          sem: row.sem,
          code: row.code,
          subject: row.subject,
          rolls: new Set()
        };
      }
      if (row.roll) studentsByCode[row.code][comboKey].rolls.add(row.roll);
      else studentsByCode[row.code][comboKey].rolls.add(`__anon_${studentsByCode[row.code][comboKey].rolls.size}`);
    });

    const memoCounts = {};
    if (memoSnap?.exists()) {
      Object.entries(memoSnap.val() || {}).forEach(([frameKey, codesMap]) => {
        if (!codesMap || typeof codesMap !== "object") return;
        const m = String(frameKey).match(/^(\d{4}-\d{2}-\d{2})_(morning|evening)$/i);
        const dt = m ? m[1] : "";
        const sh = m ? normShift(m[2]) : "Morning";
        Object.entries(codesMap).forEach(([code, info]) => {
          const c = normCode(code);
          const cnt = Object.keys(info?.students || {}).length;
          if (dt && c && cnt > 0) {
            memoCounts[`${dt}||${sh}||${c}`] = Math.max(memoCounts[`${dt}||${sh}||${c}`] || 0, cnt);
          }
        });
      });
    }

    const seatingCounts = {};
    if (seatingSnap?.exists()) {
      const walkSeat = (node, frameDate = "", frameShift = "") => {
        if (!node || typeof node !== "object") return;
        const m = String(frameDate).match(/^(\d{4}-\d{2}-\d{2})_(morning|evening)$/i);
        if (m) {
          frameDate = m[1];
          frameShift = normShift(m[2]);
        }
        if (Array.isArray(node.records)) {
          node.records.forEach((r) => {
            const c = normCode(r?.code ?? r?.paperCode ?? r?.PaperCode ?? "");
            const dt = normDateISO(r?.date ?? r?.examDate ?? frameDate);
            const sh = normShift(r?.shift ?? frameShift);
            if (dt && c) {
              const k = `${dt}||${sh}||${c}`;
              seatingCounts[k] = (seatingCounts[k] || 0) + 1;
            }
          });
          return;
        }
        Object.entries(node).forEach(([k, v]) => {
          if (v && typeof v === "object") {
            const km = String(k).match(/^(\d{4}-\d{2}-\d{2})_(morning|evening)$/i);
            walkSeat(v, km ? km[1] : frameDate, km ? normShift(km[2]) : frameShift);
          }
        });
      };
      walkSeat(seatingSnap.val());
    }

    return { schedules, studentsByCode, memoCounts, seatingCounts };
  }

  async function generateStatement() {
    saveRangeLocal();
    const fDate = normDateISO(fromEl.value);
    const tDate = normDateISO(toEl.value);
    const sFilter = (shiftEl.value || "ALL").toUpperCase();
    if (!fDate || !tDate || fDate > tDate) return setErr("Valid From aur To date select karein.");

    setErr("");
    areaEl.innerHTML = `<div class="small" style="text-align:center;padding:14px;">Loading schedule &amp; student strength...</div>`;

    const { schedules, studentsByCode, memoCounts, seatingCounts } = await readScheduleAndStudents();
    const dateShiftMap = {};

    schedules.forEach((sc) => {
      if (sc.date < fDate || sc.date > tDate) return;
      if (sFilter !== "ALL" && sc.shift.toUpperCase() !== sFilter) return;

      const dsKey = `${sc.date}||${sc.shift}`;
      if (!dateShiftMap[dsKey]) {
        dateShiftMap[dsKey] = { date: sc.date, shift: sc.shift, seenCodes: new Set(), items: [], shiftTotal: 0 };
      }
      if (dateShiftMap[dsKey].seenCodes.has(sc.code)) return;
      dateShiftMap[dsKey].seenCodes.add(sc.code);

      const combos = studentsByCode[sc.code];
      if (combos && Object.keys(combos).length) {
        Object.values(combos).forEach((entry) => {
          const count = entry.rolls.size;
          dateShiftMap[dsKey].items.push({
            course: entry.course || sc.course || "-",
            sem: entry.sem || "-",
            code: sc.code,
            subject: entry.subject || sc.subject || "-",
            count
          });
          dateShiftMap[dsKey].shiftTotal += count;
        });
      } else {
        const key3 = `${sc.date}||${sc.shift}||${sc.code}`;
        const fbCount = memoCounts[key3] || seatingCounts[key3] || 0;
        dateShiftMap[dsKey].items.push({
          course: sc.course || "-",
          sem: "-",
          code: sc.code,
          subject: sc.subject || (fbCount ? "-" : "No Students Found in Cut-List"),
          count: fbCount
        });
        dateShiftMap[dsKey].shiftTotal += fbCount;
      }
    });

    const sortedKeys = Object.keys(dateShiftMap).sort((a, b) => {
      const [da, sa] = a.split("||");
      const [db, sb] = b.split("||");
      if (da !== db) return da.localeCompare(db);
      return sa === "Morning" ? -1 : 1;
    });

    const groups = sortedKeys.map((k) => {
      const g = dateShiftMap[k];
      g.items.sort((x, y) => x.course.localeCompare(y.course) || x.sem.localeCompare(y.sem) || x.code.localeCompare(y.code));
      return { date: g.date, shift: g.shift, items: g.items, shiftTotal: g.shiftTotal };
    });

    const grandTotal = groups.reduce((sum, g) => sum + g.shiftTotal, 0);
    cachedReport = { fromDate: fDate, toDate: tDate, shift: sFilter, groups, grandTotal };
    totalBadge.textContent = `Grand Total: ${grandTotal}`;

    if (!groups.length) {
      areaEl.innerHTML = `<div class="err">Is date range aur shift mein koi scheduled paper nahi mila.</div>`;
      return setErr("Is date range aur shift mein koi scheduled paper nahi mila.");
    }

    let sr = 1;
    const rowsHtml = groups.map((g) => {
      const dDisp = fmtDate(g.date);
      const itemRows = g.items.map((it) => `
        <tr>
          <td><b>${sr++}</b></td>
          <td><b>${esc(dDisp)}</b></td>
          <td>${esc(g.shift)}</td>
          <td style="text-align:left;">${esc(it.course)}</td>
          <td>${esc(it.sem)}</td>
          <td><b>${esc(it.code)}</b></td>
          <td style="text-align:left;">${esc(it.subject)}</td>
          <td><b>${it.count}</b></td>
        </tr>
      `).join("");
      return `
        ${itemRows}
        <tr style="background:#e2e8f0;font-weight:700;">
          <td colspan="7" style="text-align:right;">Total Strength — ${esc(dDisp)} (${esc(g.shift)} Shift):</td>
          <td>${g.shiftTotal}</td>
        </tr>
      `;
    }).join("");

    const college = (prof.collegeName || "GOVT. COLLEGE SAMPLA").toUpperCase();
    areaEl.innerHTML = `
      <div style="text-align:center;margin-bottom:10px;">
        <h4 style="margin:0;">${esc(college)} (Centre No. ${esc(centreCode)})</h4>
        <div class="small" style="font-weight:700;">
          Consolidated Strength Statement | ${esc(fmtDate(fDate))} to ${esc(fmtDate(tDate))} | Shift: ${esc(sFilter)}
        </div>
      </div>
      <table>
        <thead>
          <tr>
            <th>Sr.</th><th>Exam Date</th><th>Shift</th><th>Course Name</th>
            <th>Sem</th><th>Paper Code</th><th>Subject Name</th><th>Students</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml}
          <tr style="background:#dcfce7;font-weight:800;">
            <td colspan="7" style="text-align:right;">GRAND TOTAL STRENGTH:</td>
            <td>${grandTotal}</td>
          </tr>
        </tbody>
      </table>
    `;
    setOk(`Statement ready: ${groups.length} shifts, Total ${grandTotal} students.`);
  }

  function exportExcel() {
    if (!cachedReport || !cachedReport.groups.length || typeof window.XLSX === "undefined") return;
    const aoa = [
      ["Sr.", "Exam Date", "Shift", "Course Name", "Sem", "Paper Code", "Subject Name", "Students"]
    ];
    let sr = 1;
    cachedReport.groups.forEach((g) => {
      const dDisp = fmtDate(g.date);
      g.items.forEach((it) => aoa.push([sr++, dDisp, g.shift, it.course, it.sem, it.code, it.subject, it.count]));
      aoa.push(["", "", "", "", "", "", `Total (${dDisp} ${g.shift})`, g.shiftTotal]);
    });
    aoa.push(["", "", "", "", "", "", "GRAND TOTAL", cachedReport.grandTotal]);
    const wb = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(aoa), "Consolidated_Strength");
    window.XLSX.writeFile(wb, `Consolidated_Strength_${cachedReport.fromDate}_to_${cachedReport.toDate}.xlsx`);
  }

  fromEl.addEventListener("change", saveRangeLocal);
  toEl.addEventListener("change", saveRangeLocal);
  shiftEl.addEventListener("change", saveRangeLocal);
  container.querySelector("#consGenBtn").addEventListener("click", generateStatement);
  container.querySelector("#consExcelBtn").addEventListener("click", exportExcel);
  container.querySelector("#consPrintBtn").addEventListener("click", () => {
    if (!cachedReport || !cachedReport.groups.length) return setErr("Pehle statement generate karein.");
    const w = window.open("", "_blank");
    w.document.write(`<!DOCTYPE html><html><head><title>Consolidated Strength</title><style>
      @page{size:A4 landscape;margin:10mm;}body{font-family:Arial,sans-serif;color:#000;}
      table{width:100%;border-collapse:collapse;font-size:12px;text-align:center;}th,td{border:1px solid #000;padding:5px 6px;}
    </style></head><body>${areaEl.innerHTML}<script>setTimeout(()=>window.print(),300)<\/script></body></html>`);
    w.document.close();
  });

  const scheduleLiveRefresh = () => {
    if (destroyed) return;
    clearTimeout(genTimer);
    genTimer = setTimeout(() => {
      if (!destroyed) generateStatement().catch(() => {});
    }, 250);
  };

  ["examSchedule", "schedule", "students", "studentMaster", "cutList", "memoStates", "seatings"].forEach((sec) => {
    const off = onValue(ref(rtdb, `centers/${centreCode}/${sec}`), () => {
      scheduleLiveRefresh();
    });
    unsubs.push(off);
  });

  restoreRangeLocal();
  generateStatement().catch(() => {});

  return () => {
    destroyed = true;
    clearTimeout(genTimer);
    unsubs.forEach((fn) => fn?.());
  };
}

export const mountConsolidatedModule = mountStrengthModule;
export const mountConsolidatedStrength = mountStrengthModule;
export const mountStrengthBoard = mountStrengthModule;
export const mountConsolidatedBoard = mountStrengthModule;
export const mountStrengthUI = mountStrengthModule;
export const mountConsolidatedUI = mountStrengthModule;
export const mountStrengthStudio = mountStrengthModule;
export const mountConsolidatedStudio = mountStrengthModule;
export const mountStrength = mountStrengthModule;
export const initStrength = mountStrengthModule;
export const renderStrength = mountStrengthModule;
export default mountStrengthModule;
