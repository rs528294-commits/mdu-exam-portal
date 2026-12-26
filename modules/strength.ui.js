import { ref, get } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { rtdb } from "../config/firebase-config.js";
import {
  getMyCentreCode,
  getMyUsername,
  normDateISO,
  normShift,
  cleanCode,
  normUser
} from "../services/center-db.service.js";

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
  return p.length === 3 && p[0].length === 4 ? `${p[2]}-${p[1]}-${p[0]}` : d || "";
}

function userMatches(rowUser, targetUser) {
  const r = normUser(rowUser);
  const t = normUser(targetUser);
  if (!t || !r || r === "undefined") return true;
  return r === t;
}

export function mountConsolidatedStrength(container, { username, frame }) {
  const baseDate = normDateISO(frame?.date) || new Date().toISOString().slice(0, 10);
  let lastReport = null;

  container.innerHTML = `
    <style>
      .str-banner { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; background: #ecfdf5; border: 1.5px solid #0f766e; border-radius: 8px; padding: 10px 14px; margin: 10px 0; font-weight: 700; }
      .str-subtotal td { background: #e2e8f0; font-weight: 700; border-top: 1.5px solid #000; border-bottom: 1.5px solid #000; }
      .str-grand td { background: #d1fae5; font-weight: 800; border: 2px solid #000; }
    </style>

    <div class="subbox row" style="justify-content:space-between;">
      <h3 style="margin:0;">6. Consolidated Strength Statement</h3>
      <span class="badge badge-base">Pre-Exam Planning &amp; Strength Audit</span>
    </div>

    <div id="strErr" class="err"></div>

    <div class="subbox row" style="align-items:flex-end;">
      <div>
        <label class="small fw-bold">From Date:</label>
        <input id="strFrom" type="date" value="${esc(baseDate)}" />
      </div>
      <div>
        <label class="small fw-bold">To Date:</label>
        <input id="strTo" type="date" value="${esc(baseDate)}" />
      </div>
      <div>
        <label class="small fw-bold">Shift Filter:</label>
        <select id="strShift">
          <option value="ALL" selected>All Shifts (Morning + Evening)</option>
          <option value="Morning">Morning Shift Only</option>
          <option value="Evening">Evening Shift Only</option>
        </select>
      </div>
      <button type="button" id="strGenBtn">Generate Statement</button>
      <button type="button" id="strPrintBtn" class="secondary">Print / Save PDF</button>
      <button type="button" id="strExcelBtn" class="ghost">Download Excel (.xlsx)</button>
    </div>

    <div id="strBanner" class="str-banner hidden">
      <span id="strRangeTxt"></span>
      <span id="strGrandTxt"></span>
    </div>

    <div class="table-responsive">
      <table>
        <thead>
          <tr>
            <th>Sr.</th>
            <th>Exam Date</th>
            <th>Shift</th>
            <th>Course Name</th>
            <th>Sem / Year</th>
            <th>Paper Code</th>
            <th>Subject Name</th>
            <th>Students</th>
          </tr>
        </thead>
        <tbody id="strBody">
          <tr><td colspan="8" style="text-align:center;color:#64748b;padding:18px;">Select From Date &amp; To Date and click "Generate Statement".</td></tr>
        </tbody>
      </table>
    </div>
  `;

  const setErr = (m) => { container.querySelector("#strErr").textContent = m || ""; };

  async function buildReport() {
    setErr("");
    const fDate = normDateISO(container.querySelector("#strFrom").value);
    const tDate = normDateISO(container.querySelector("#strTo").value);
    const shiftFilter = container.querySelector("#strShift").value || "ALL";
    if (!fDate || !tDate) return setErr("From Date aur To Date select karein.");
    if (fDate > tDate) return setErr("From Date, To Date se badi nahi ho sakti.");

    const tbody = container.querySelector("#strBody");
    tbody.innerHTML = `<tr><td colspan="8" style="text-align:center;padding:16px;">Calculating consolidated strength...</td></tr>`;

    const code = await getMyCentreCode();
    const tUser = username || getMyUsername();
    const [schedSnap, studSnap] = await Promise.all([
      get(ref(rtdb, `centers/${code}/schedule`)).catch(() => null),
      get(ref(rtdb, `centers/${code}/students`)).catch(() => null)
    ]);

    const studentsByCode = new Map();
    const studList = studSnap?.exists() ? Object.values(studSnap.val() || {}) : [];
    studList.forEach((st) => {
      if (!st || typeof st !== "object") return;
      if (!userMatches(st.username ?? st.Username ?? "", tUser)) return;
      const roll = String(st.roll ?? st["Roll No"] ?? st.RollNo ?? "").trim();
      const pCode = cleanCode(st.code ?? st.paperCode ?? st["Paper Code"] ?? "");
      if (!roll || !pCode) return;
      const course = String(st.course ?? st.Course ?? "-").trim() || "-";
      const sem = String(st.sem ?? st.semester ?? st.Semester ?? "-").trim() || "-";
      const subject = String(st.subject ?? st["Subject Name"] ?? "-").trim() || "-";
      const comboKey = `${course}||${sem}||${subject}`;
      if (!studentsByCode.has(pCode)) studentsByCode.set(pCode, new Map());
      const cmap = studentsByCode.get(pCode);
      const entry = cmap.get(comboKey) || { course, sem, code: pCode, subject, count: 0 };
      entry.count += 1;
      cmap.set(comboKey, entry);
    });

    const schedList = schedSnap?.exists() ? Object.values(schedSnap.val() || {}) : [];
    const groupsMap = new Map();

    schedList.forEach((item) => {
      if (!item || typeof item !== "object") return;
      if (!userMatches(item.username ?? item.Username ?? "", tUser)) return;
      const pCode = cleanCode(item.code ?? item.paperCode ?? item["Paper Code"] ?? "");
      const sDate = normDateISO(item.date ?? item.Date ?? item["Exam Date"] ?? "");
      const sh = normShift(item.shift ?? item.Shift ?? "Morning");
      if (!pCode || !sDate) return;
      if (sDate < fDate || sDate > tDate) return;
      if (shiftFilter !== "ALL" && sh !== shiftFilter) return;

      const key = `${sDate}||${sh}`;
      if (!groupsMap.has(key)) {
        groupsMap.set(key, { date: sDate, shift: sh, seen: new Set(), items: [], shiftTotal: 0 });
      }
      const grp = groupsMap.get(key);
      if (grp.seen.has(pCode)) return;
      grp.seen.add(pCode);

      const combos = studentsByCode.get(pCode);
      if (combos && combos.size) {
        combos.forEach((entry) => {
          grp.items.push({ ...entry });
          grp.shiftTotal += entry.count;
        });
      } else {
        grp.items.push({ course: "-", sem: "-", code: pCode, subject: "No Students Found in Cut-List", count: 0 });
      }
    });

    const sortedKeys = [...groupsMap.keys()].sort((a, b) => {
      const [da, sa] = a.split("||");
      const [db, sb] = b.split("||");
      if (da !== db) return da.localeCompare(db);
      return sa === "Morning" ? -1 : 1;
    });

    let grandTotal = 0;
    const groups = sortedKeys.map((k) => {
      const g = groupsMap.get(k);
      g.items.sort((x, y) => x.course.localeCompare(y.course) || x.sem.localeCompare(y.sem) || x.code.localeCompare(y.code));
      grandTotal += g.shiftTotal;
      return { date: g.date, shift: g.shift, items: g.items, shiftTotal: g.shiftTotal };
    });

    lastReport = { fromDate: fDate, toDate: tDate, shiftFilter, groups, grandTotal };
    renderReport();
  }

  function renderReport() {
    const banner = container.querySelector("#strBanner");
    const tbody = container.querySelector("#strBody");

    if (!lastReport || !lastReport.groups.length) {
      banner.classList.add("hidden");
      tbody.innerHTML = `<tr><td colspan="8" style="text-align:center;color:#b91c1c;padding:16px;font-weight:700;">Is Date Range aur Shift mein koi scheduled paper nahi mila.</td></tr>`;
      return;
    }

    banner.classList.remove("hidden");
    container.querySelector("#strRangeTxt").textContent =
      `Period: ${fmtDate(lastReport.fromDate)} to ${fmtDate(lastReport.toDate)} | Shift: ${lastReport.shiftFilter}`;
    container.querySelector("#strGrandTxt").textContent = `Grand Total Strength: ${lastReport.grandTotal}`;

    let sr = 1;
    let html = "";
    lastReport.groups.forEach((g) => {
      const dStr = fmtDate(g.date);
      g.items.forEach((it) => {
        html += `<tr>
          <td><b>${sr++}</b></td><td><b>${esc(dStr)}</b></td><td>${esc(g.shift)}</td>
          <td>${esc(it.course)}</td><td>${esc(it.sem)}</td><td><b>${esc(it.code)}</b></td>
          <td>${esc(it.subject)}</td><td><b>${it.count}</b></td>
        </tr>`;
      });
      html += `<tr class="str-subtotal"><td colspan="7" style="text-align:right;">Total Strength — ${esc(dStr)} (${esc(g.shift)} Shift):</td><td>${g.shiftTotal}</td></tr>`;
    });
    html += `<tr class="str-grand"><td colspan="7" style="text-align:right;">GRAND TOTAL STRENGTH:</td><td>${lastReport.grandTotal}</td></tr>`;
    tbody.innerHTML = html;
  }

  container.querySelector("#strGenBtn").addEventListener("click", buildReport);
  container.querySelector("#strPrintBtn").addEventListener("click", () => {
    if (!lastReport || !lastReport.groups.length) return setErr("Pehle statement generate karein.");
    const prof = window.mduPortal?.getProfile?.() || {};
    const tableHtml = container.querySelector("table").outerHTML;
    const w = window.open("", "_blank");
    w.document.write(`<!DOCTYPE html><html><head><title>Consolidated Strength</title><style>@page{size:A4 landscape;margin:8mm;}body{font-family:Arial,sans-serif;color:#000;}table{width:100%;border-collapse:collapse;font-size:12px;text-align:center;}th,td{border:1.5px solid #000;padding:4px;}.str-subtotal td{background:#e2e8f0;font-weight:700;}.str-grand td{background:#d1fae5;font-weight:800;}</style></head><body>
      <h3 style="text-align:center;margin:0 0 4px;">${esc((prof.collegeName || "GOVT. COLLEGE SAMPLA").toUpperCase())} (Centre No. ${esc(prof.centreCode || "819")})</h3>
      <div style="text-align:center;font-weight:700;margin-bottom:8px;">CONSOLIDATED EXAM STRENGTH STATEMENT | ${esc(fmtDate(lastReport.fromDate))} to ${esc(fmtDate(lastReport.toDate))} | ${esc(lastReport.shiftFilter)}</div>
      ${tableHtml}<script>setTimeout(()=>window.print(),300)<\/script></body></html>`);
    w.document.close();
  });
  container.querySelector("#strExcelBtn").addEventListener("click", () => {
    if (typeof window.XLSX === "undefined" || !lastReport?.groups?.length) return;
    const aoa = [["Sr.", "Exam Date", "Shift", "Course Name", "Sem / Year", "Paper Code", "Subject Name", "Total Students"]];
    let sr = 1;
    lastReport.groups.forEach((g) => {
      const dStr = fmtDate(g.date);
      g.items.forEach((it) => aoa.push([sr++, dStr, g.shift, it.course, it.sem, it.code, it.subject, it.count]));
      aoa.push(["", "", "", "", "", "", `Total Strength — ${dStr} (${g.shift} Shift):`, g.shiftTotal]);
    });
    aoa.push(["", "", "", "", "", "", "GRAND TOTAL STRENGTH:", lastReport.grandTotal]);
    const wb = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(aoa), "Consolidated_Strength");
    window.XLSX.writeFile(wb, `Consolidated_Strength_${lastReport.fromDate}_to_${lastReport.toDate}.xlsx`);
  });

  return () => {};
}
