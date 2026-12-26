import { subscribeAnswerSheetSources, buildAnswerSheetDashboard } from "../services/answersheet.service.js";
import { normalizeDateISO } from "../services/seating.service.js";

function esc(v) {
  return String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function fmtDate(iso) {
  const p = String(iso || "").split("-");
  return p.length === 3 && p[0].length === 4 ? `${p[2]}-${p[1]}-${p[0]}` : iso || "";
}

export function mountAnswerSheetRecord(container, { frame }) {
  let memoRaw = null, legacyMemoRaw = null, lastData = null;
  const defDate = normalizeDateISO(frame?.date) || new Date().toISOString().slice(0, 10);

  container.innerHTML = `
    <div class="subbox">
      <h3 style="margin:0 0 8px 0;">7. Answer Sheet Consumption Record</h3>
      <div class="row">
        <label class="small">From: <input type="date" id="asFrom" value="${defDate}" /></label>
        <label class="small">To: <input type="date" id="asTo" value="${defDate}" /></label>
        <select id="asShift">
          <option value="ALL">All Shifts</option>
          <option value="Morning">Morning Only</option>
          <option value="Evening">Evening Only</option>
        </select>
        <button type="button" id="asGenBtn">Generate Record</button>
        <button type="button" id="asExcelBtn" class="secondary">Download Excel</button>
      </div>
    </div>
    <div id="asSummary" class="row subbox"></div>
    <div id="asOut" class="subbox" style="overflow:auto;background:#fff;"></div>
  `;

  function generate() {
    lastData = buildAnswerSheetDashboard({
      memoRaw, legacyMemoRaw,
      fromDate: container.querySelector("#asFrom").value,
      toDate: container.querySelector("#asTo").value,
      shiftFilter: container.querySelector("#asShift").value
    });
    const g = lastData.grand;
    container.querySelector("#asSummary").innerHTML = `
      <span class="badge badge-base">Present (Base): ${g.present}</span>
      <span class="badge badge-ov">Extra Sheets (UMC): ${g.extra}</span>
      <span class="badge badge-base">Total Consumed: ${g.consumed}</span>
      <span class="badge badge-base">Absent: ${g.absent} | UMC: ${g.umc}</span>
    `;
    const out = container.querySelector("#asOut");
    if (!lastData.shifts.length) {
      out.innerHTML = `<p>Is range mein koi saved Memo record nahi mila.</p>`;
      return;
    }
    out.innerHTML = lastData.shifts.map((sh) => `
      <div style="margin-bottom:14px;">
        <strong>${esc(fmtDate(sh.date))} — ${esc(sh.shift)} Shift</strong>
        <table>
          <thead><tr><th>Code</th><th>Course</th><th>Subject</th><th>Total</th><th>Present</th><th>Absent</th><th>UMC</th><th>Extra</th><th>Consumed</th></tr></thead>
          <tbody>
            ${sh.codes.map((c) => `<tr><td><b>${esc(c.code)}</b></td><td>${esc(c.course)}</td><td>${esc(c.subject)}</td><td>${c.total}</td><td>${c.present}</td><td>${c.absent}</td><td>${c.umc}</td><td>${c.extra}</td><td><b>${c.consumed}</b></td></tr>`).join("")}
            <tr style="background:#f1f5f9;"><td colspan="3"><b>${esc(sh.shift)} Total</b></td><td><b>${sh.present + sh.absent}</b></td><td><b>${sh.present}</b></td><td><b>${sh.absent}</b></td><td><b>${sh.umc}</b></td><td><b>${sh.extra}</b></td><td><b>${sh.consumed}</b></td></tr>
          </tbody>
        </table>
      </div>
    `).join("");
  }

  container.querySelector("#asGenBtn").addEventListener("click", generate);
  container.querySelector("#asExcelBtn").addEventListener("click", () => {
    if (!lastData || typeof window.XLSX === "undefined") return;
    const aoa = [["Date", "Shift", "Code", "Course", "Subject", "Total", "Present", "Absent", "UMC", "Extra", "Consumed"]];
    lastData.shifts.forEach((sh) => {
      sh.codes.forEach((c) => aoa.push([fmtDate(sh.date), sh.shift, c.code, c.course, c.subject, c.total, c.present, c.absent, c.umc, c.extra, c.consumed]));
    });
    const wb = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(aoa), "Answer_Sheet_Log");
    window.XLSX.writeFile(wb, "Answer_Sheet_Record.xlsx");
  });

  const unsub = subscribeAnswerSheetSources((d) => {
    memoRaw = d.memoRaw;
    legacyMemoRaw = d.legacyMemoRaw;
    generate();
  });

  return () => unsub?.();
}
