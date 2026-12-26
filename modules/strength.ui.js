import { subscribeStrengthSources, buildConsolidatedStrength } from "../services/strength.service.js";
import { normalizeDateISO } from "../services/seating.service.js";

function esc(v) {
  return String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function fmtDate(iso) {
  const p = String(iso || "").split("-");
  return p.length === 3 && p[0].length === 4 ? `${p[2]}-${p[1]}-${p[0]}` : iso || "";
}

export function mountConsolidatedStrength(container, { frame }) {
  let scheduleRaw = null;
  let studentsRaw = null;
  let lastReport = null;
  const defDate = normalizeDateISO(frame?.date) || new Date().toISOString().slice(0, 10);

  container.innerHTML = `
    <div class="subbox">
      <h3 style="margin:0 0 8px 0;">6. Consolidated Strength Statement</h3>
      <div class="row">
        <label class="small">From: <input type="date" id="csFrom" value="${defDate}" /></label>
        <label class="small">To: <input type="date" id="csTo" value="${defDate}" /></label>
        <select id="csShift">
          <option value="ALL">All Shifts</option>
          <option value="Morning">Morning Only</option>
          <option value="Evening">Evening Only</option>
        </select>
        <button type="button" id="csGenBtn">Generate Statement</button>
        <button type="button" id="csPrintBtn" class="warn">Print / PDF</button>
        <button type="button" id="csExcelBtn" class="secondary">Download Excel</button>
      </div>
    </div>
    <div id="csOut" class="subbox" style="overflow:auto;background:#fff;"></div>
  `;

  function generate() {
    const f = container.querySelector("#csFrom").value;
    const t = container.querySelector("#csTo").value;
    const s = container.querySelector("#csShift").value;
    lastReport = buildConsolidatedStrength({ scheduleRaw, studentsRaw, fromDate: f, toDate: t, shiftFilter: s });
    const out = container.querySelector("#csOut");
    if (!lastReport.groups.length) {
      out.innerHTML = `<p>Is range aur shift mein koi scheduled paper nahi mila.</p>`;
      return;
    }
    let sr = 1;
    const body = lastReport.groups.map((g) => {
      const rows = g.items.map((it) => `<tr><td>${sr++}</td><td>${esc(fmtDate(g.date))}</td><td>${esc(g.shift)}</td><td>${esc(it.course)}</td><td>${esc(it.sem)}</td><td><b>${esc(it.code)}</b></td><td>${esc(it.subject)}</td><td><b>${it.count}</b></td></tr>`).join("");
      return rows + `<tr style="background:#f1f5f9;"><td colspan="7" style="text-align:right;"><b>Total (${esc(fmtDate(g.date))} ${esc(g.shift)}):</b></td><td><b>${g.shiftTotal}</b></td></tr>`;
    }).join("");
    out.innerHTML = `
      <table>
        <thead><tr><th>Sr</th><th>Date</th><th>Shift</th><th>Course</th><th>Sem</th><th>Paper Code</th><th>Subject</th><th>Students</th></tr></thead>
        <tbody>${body}<tr style="background:#d1fae5;"><td colspan="7" style="text-align:right;"><b>GRAND TOTAL:</b></td><td><b>${lastReport.grandTotal}</b></td></tr></tbody>
      </table>
    `;
  }

  container.querySelector("#csGenBtn").addEventListener("click", generate);
  container.querySelector("#csPrintBtn").addEventListener("click", () => {
    const html = container.querySelector("#csOut").innerHTML;
    if (!html) return;
    const w = window.open("", "_blank");
    w.document.write(`<!DOCTYPE html><html><head><title>Consolidated Strength</title><style>@page{size:A4 landscape;margin:10mm;}table{width:100%;border-collapse:collapse;font-size:12px;}th,td{border:1px solid #000;padding:5px;}</style></head><body><h3>Consolidated Strength Statement</h3>${html}<script>setTimeout(()=>window.print(),300)<\/script></body></html>`);
    w.document.close();
  });
  container.querySelector("#csExcelBtn").addEventListener("click", () => {
    if (!lastReport || typeof window.XLSX === "undefined") return;
    const aoa = [["Date", "Shift", "Course", "Sem", "Paper Code", "Subject", "Students"]];
    lastReport.groups.forEach((g) => {
      g.items.forEach((it) => aoa.push([fmtDate(g.date), g.shift, it.course, it.sem, it.code, it.subject, it.count]));
      aoa.push([fmtDate(g.date), `${g.shift} Total`, "", "", "", "", g.shiftTotal]);
    });
    aoa.push(["GRAND TOTAL", "", "", "", "", "", lastReport.grandTotal]);
    const wb = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(aoa), "Strength");
    window.XLSX.writeFile(wb, "Consolidated_Strength.xlsx");
  });

  const unsub = subscribeStrengthSources((data) => {
    scheduleRaw = data.scheduleRaw;
    studentsRaw = data.studentsRaw;
    generate();
  });

  return () => unsub?.();
}
