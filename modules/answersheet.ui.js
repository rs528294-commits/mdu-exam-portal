import { loadAnswerSheetDashboard } from "../services/answersheet.service.js";
import { normDateISO } from "../services/center-db.service.js";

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

export function mountAnswerSheetRecord(container, { username, frame }) {
  const baseDate = normDateISO(frame?.date) || new Date().toISOString().slice(0, 10);
  let bundle = null;

  container.innerHTML = `
    <style>
      .ans-strip { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 8px; }
      .ans-kpi { background: #fff; border: 1px solid #cbd5e1; border-radius: 8px; padding: 8px 12px; font-weight: 700; font-size: 13px; }
      .ans-day { border: 1.5px solid #0f172a; border-radius: 8px; padding: 12px; margin-bottom: 12px; background: #fff; }
      .ans-day-tot { background: #475569; color: #fff; border-radius: 6px; padding: 7px 10px; font-weight: 700; display: flex; justify-content: space-between; flex-wrap: wrap; gap: 8px; font-size: 13px; }
      .ans-grand { background: #0f172a; color: #fff; border-radius: 8px; padding: 10px 14px; font-weight: 700; display: flex; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
    </style>

    <div class="subbox row" style="justify-content:space-between;">
      <div>
        <h3 style="margin:0;">7. Answer Sheet Consumption Record</h3>
        <small style="color:#475569;">From memos &amp; answerSheetLog (Base = Present, Extra = UMC 2nd Sheet).</small>
      </div>
      <button type="button" id="ansExcelBtn" class="secondary">Download Excel (.xlsx)</button>
    </div>

    <div id="ansErr" class="err"></div>

    <div class="subbox row" style="align-items:flex-end;">
      <div>
        <label class="small fw-bold">From Date:</label>
        <input id="ansFrom" type="date" value="${esc(baseDate)}" />
      </div>
      <div>
        <label class="small fw-bold">To Date:</label>
        <input id="ansTo" type="date" value="${esc(baseDate)}" />
      </div>
      <div>
        <label class="small fw-bold">Shift Filter:</label>
        <select id="ansShift">
          <option value="ALL" selected>All Shifts (Morning + Evening)</option>
          <option value="Morning">Morning Shift Only</option>
          <option value="Evening">Evening Shift Only</option>
        </select>
      </div>
      <button type="button" id="ansGenBtn">Generate Record</button>
    </div>

    <div id="ansStrip" class="ans-strip">
      <div class="ans-kpi">Present (Base): 0</div>
      <div class="ans-kpi">Extra Sheets (UMC): 0</div>
      <div class="ans-kpi">Total Consumed: 0</div>
      <div class="ans-kpi">Absent / UMC: 0 / 0</div>
    </div>

    <div id="ansArea" style="margin-top:12px;">
      <p style="color:#64748b;text-align:center;">From Date aur To Date select karke "Generate Record" dabayein.</p>
    </div>
  `;

  const setErr = (m) => { container.querySelector("#ansErr").textContent = m || ""; };

  function filteredShifts() {
    const sf = container.querySelector("#ansShift").value || "ALL";
    return (bundle?.shifts || []).filter((s) => sf === "ALL" || s.shift === sf);
  }

  function render() {
    const shifts = filteredShifts();
    let gP = 0, gE = 0, gC = 0, gA = 0, gU = 0;
    shifts.forEach((s) => { gP += s.present; gE += s.extra; gC += s.consumed; gA += s.absent; gU += s.umc; });

    container.querySelector("#ansStrip").innerHTML = `
      <div class="ans-kpi">Present (Base): <span style="color:#15803d;">${gP}</span></div>
      <div class="ans-kpi">Extra Sheets (UMC): <span style="color:#0369a1;">${gE}</span></div>
      <div class="ans-kpi">Total Consumed: <b>${gC}</b></div>
      <div class="ans-kpi">Absent / UMC: <span style="color:#b91c1c;">${gA} / ${gU}</span></div>
    `;

    const area = container.querySelector("#ansArea");
    if (!shifts.length) {
      area.innerHTML = `<div class="err">Is Date Range aur Shift mein koi saved Memo / Answer Sheet record nahi mila.</div>`;
      return;
    }

    const byDate = new Map();
    shifts.forEach((s) => {
      if (!byDate.has(s.date)) byDate.set(s.date, []);
      byDate.get(s.date).push(s);
    });

    let html = "";
    byDate.forEach((dShifts, d) => {
      let dTot = 0, dP = 0, dA = 0, dU = 0, dE = 0, dC = 0;
      const blocks = dShifts.map((sh) => {
        const sTot = sh.present + sh.absent;
        dTot += sTot; dP += sh.present; dA += sh.absent; dU += sh.umc; dE += sh.extra; dC += sh.consumed;
        const rows = (sh.codes || []).map((c) => `
          <tr>
            <td><b>${esc(c.code)}</b></td><td>${esc(c.course || "-")}</td><td>${esc(c.subject || "-")}</td>
            <td style="text-align:center;">${c.total}</td>
            <td style="text-align:center;color:#15803d;font-weight:700;">${c.present}</td>
            <td style="text-align:center;color:#b91c1c;">${c.absent}</td>
            <td style="text-align:center;">${c.umc}</td>
            <td style="text-align:center;color:#0369a1;font-weight:700;">${c.extra}</td>
            <td style="text-align:center;font-weight:700;">${c.consumed}</td>
          </tr>
        `).join("");
        return `
          <div style="margin-bottom:10px;">
            <div class="row" style="justify-content:space-between;margin-bottom:4px;">
              <span class="badge ${sh.shift === "Morning" ? "badge-ov" : "badge-base"}">${esc(sh.shift)} Shift</span>
              <span class="small fw-bold">Extra Sheet Rolls: ${esc((sh.extraRolls || []).join(", ") || "None")}</span>
            </div>
            <table>
              <thead><tr><th>Code</th><th>Course</th><th>Subject</th><th>Total</th><th>Present</th><th>Absent</th><th>UMC</th><th>Extra</th><th>Consumed</th></tr></thead>
              <tbody>
                ${rows}
                <tr class="str-subtotal"><td colspan="3" style="text-align:right;">${esc(sh.shift)} Total:</td><td style="text-align:center;">${sTot}</td><td style="text-align:center;">${sh.present}</td><td style="text-align:center;">${sh.absent}</td><td style="text-align:center;">${sh.umc}</td><td style="text-align:center;">${sh.extra}</td><td style="text-align:center;">${sh.consumed}</td></tr>
              </tbody>
            </table>
          </div>
        `;
      }).join("");

      html += `
        <div class="ans-day">
          <div style="font-weight:700;margin-bottom:8px;">Date: ${esc(fmtDate(d))}</div>
          ${blocks}
          <div class="ans-day-tot">
            <span>Day Total (${esc(fmtDate(d))}):</span>
            <span>Total: ${dTot} | Present: ${dP} | Absent: ${dA} | UMC: ${dU} | Extra: ${dE} | Consumed: ${dC}</span>
          </div>
        </div>
      `;
    });

    html += `
      <div class="ans-grand">
        <span>GRAND TOTAL (Selected Range)</span>
        <span>Present: ${gP} | Absent: ${gA} | UMC: ${gU} | Extra: ${gE} | Consumed: ${gC}</span>
      </div>
    `;
    area.innerHTML = html;
  }

  async function runLoad() {
    setErr("");
    const fDate = normDateISO(container.querySelector("#ansFrom").value);
    const tDate = normDateISO(container.querySelector("#ansTo").value);
    if (fDate && tDate && fDate > tDate) return setErr("From Date, To Date se badi nahi ho sakti.");
    bundle = await loadAnswerSheetDashboard({ username, fromDate: fDate, toDate: tDate });
    render();
  }

  container.querySelector("#ansGenBtn").addEventListener("click", runLoad);
  container.querySelector("#ansShift").addEventListener("change", render);
  container.querySelector("#ansExcelBtn").addEventListener("click", () => {
    if (typeof window.XLSX === "undefined" || !bundle) return;
    const shifts = filteredShifts();
    if (!shifts.length) return setErr("Export karne ke liye koi record nahi hai.");
    const aoa = [["Exam Date", "Shift", "Paper Code", "Course", "Subject", "Total", "Present", "Absent", "UMC", "Extra Sheet", "Consumed", "Extra Sheet Rolls"]];
    shifts.forEach((sh) => {
      const rolls = (sh.extraRolls || []).join(", ") || "None";
      (sh.codes || []).forEach((c) => aoa.push([fmtDate(sh.date), sh.shift, c.code, c.course, c.subject, c.total, c.present, c.absent, c.umc, c.extra, c.consumed, rolls]));
    });
    const wb = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(aoa), "Answer_Sheet_Record");
    window.XLSX.writeFile(wb, `Answer_Sheet_Consumption_${bundle.fromDate || "Start"}_to_${bundle.toDate || "End"}.xlsx`);
  });

  runLoad();
  return () => {};
}
