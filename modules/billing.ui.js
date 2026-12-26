import {
  subscribeBillingDataSource,
  computeBillingBundle,
  isSundayDateISO
} from "../services/billing.service.js";
import { normalizeDateISO } from "../services/seating.service.js";

function esc(v) {
  return String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function fmtDate(iso) {
  const p = String(iso || "").split("-");
  return p.length === 3 && p[0].length === 4 ? `${p[2]}-${p[1]}-${p[0]}` : iso || "";
}

export function mountBillingModule(container, { frame }) {
  let dutyRecords = [];
  let staffMaster = [];
  let lastBundle = null;
  let activeOrientation = "landscape";

  const defDate = normalizeDateISO(frame?.date) || new Date().toISOString().slice(0, 10);

  container.innerHTML = `
    <div class="subbox">
      <h3 style="margin:0 0 8px 0;">5. 3-Category Remuneration &amp; Billing Engine</h3>
      <div class="row">
        <label class="small">From: <input type="date" id="billFrom" value="${defDate}" /></label>
        <label class="small">To: <input type="date" id="billTo" value="${defDate}" /></label>
        <input id="billTitle" value="UG/PG Dec-2026" placeholder="Session Title" style="width:160px;" />
        <input id="billTypist" value="Centre Clerk" placeholder="Seating Typist" style="width:150px;" />
        <button type="button" id="billLoadDatesBtn" class="secondary">Load Dates</button>
      </div>
      <div class="row" style="margin-top:8px;">
        <label class="small"><input type="checkbox" id="billOpenClose" checked /> Include Opening &amp; Closing (Centre Supdt. &amp; Clerk)</label>
        <select id="billOpenCs"><option value="__AUTO__">Open CS: Auto</option><option value="__NONE__">Open CS: None</option></select>
        <select id="billCloseCs"><option value="__AUTO__">Close CS: Auto</option><option value="__NONE__">Close CS: None</option></select>
        <select id="billOpenClk"><option value="__AUTO__">Open Clerk: Auto</option><option value="__NONE__">Open Clerk: None</option></select>
        <select id="billCloseClk"><option value="__AUTO__">Close Clerk: Auto</option><option value="__NONE__">Close Clerk: None</option></select>
      </div>
    </div>

    <div id="billDatesBox" class="subbox hidden">
      <strong class="small">Double Payment Dates (Sundays / Holidays):</strong>
      <div id="billDatesGrid" class="row" style="margin-top:6px;"></div>
    </div>

    <div class="subbox row">
      <button type="button" id="btnCat1">Cat 1: Supdt.-in-Chief (₹250)</button>
      <button type="button" id="btnCat2">Cat 2: Consolidated Matrix</button>
      <button type="button" id="btnCat3" class="secondary">Cat 3: Chief Clerk (₹160)</button>
      <button type="button" id="btnSeatBill" class="ghost">Seating Typing Bill</button>
      <button type="button" id="btnBenSheet" class="ghost">Beneficiary ID Sheet</button>
      <button type="button" id="btnBillPrint" class="warn">Print / PDF</button>
      <button type="button" id="btnBillExcel" class="secondary">Export All Excel</button>
    </div>

    <div id="billErr" class="err"></div>
    <div id="billPreview" class="subbox" style="overflow:auto;background:#fff;"></div>
  `;

  const setErr = (m) => { container.querySelector("#billErr").textContent = m || ""; };
  const preview = container.querySelector("#billPreview");

  function fillDropdowns() {
    const names = [...new Set(staffMaster.map((s) => s.name).filter(Boolean))].sort();
    const opts = (label) => `<option value="__AUTO__">${label}: Auto</option><option value="__NONE__">${label}: None</option>` +
      names.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join("");
    container.querySelector("#billOpenCs").innerHTML = opts("Open CS");
    container.querySelector("#billCloseCs").innerHTML = opts("Close CS");
    container.querySelector("#billOpenClk").innerHTML = opts("Open Clerk");
    container.querySelector("#billCloseClk").innerHTML = opts("Close Clerk");
  }

  function loadDates() {
    setErr("");
    const f = container.querySelector("#billFrom").value;
    const t = container.querySelector("#billTo").value;
    if (!f || !t || f > t) return setErr("Valid From/To dates select karein.");
    const dates = [...new Set(dutyRecords.filter((r) => r.date >= f && r.date <= t).map((r) => r.date))].sort();
    const box = container.querySelector("#billDatesBox");
    const grid = container.querySelector("#billDatesGrid");
    if (!dates.length) {
      box.classList.add("hidden");
      return setErr("Is date range mein koi saved duty record nahi mila.");
    }
    box.classList.remove("hidden");
    grid.innerHTML = dates.map((d) => {
      const sun = isSundayDateISO(d);
      return `<div style="border:1px solid #cbd5e1;padding:4px 8px;border-radius:6px;font-size:12px;background:#fff;">
        <b>${esc(fmtDate(d))}</b> ${sun ? '<span style="color:#b91c1c;">(Sun)</span>' : ""}
        <label><input type="checkbox" class="bill-tdbl" value="${d}" ${sun ? "checked" : ""} /> T-Dbl</label>
        <label><input type="checkbox" class="bill-ndbl" value="${d}" ${sun ? "checked" : ""} /> NT-Dbl</label>
      </div>`;
    }).join("");
  }

  function compute() {
    const f = container.querySelector("#billFrom").value;
    const t = container.querySelector("#billTo").value;
    const tdbl = [...container.querySelectorAll(".bill-tdbl:checked")].map((x) => x.value);
    const ndbl = [...container.querySelectorAll(".bill-ndbl:checked")].map((x) => x.value);
    lastBundle = computeBillingBundle({
      dutyRecords, staffMaster, fromDate: f, toDate: t,
      teachingDoubleDates: tdbl, nonTeachingDoubleDates: ndbl,
      includeOpeningClosing: container.querySelector("#billOpenClose").checked,
      openingCsName: container.querySelector("#billOpenCs").value,
      closingCsName: container.querySelector("#billCloseCs").value,
      openingClerkName: container.querySelector("#billOpenClk").value,
      closingClerkName: container.querySelector("#billCloseClk").value,
      seatingTypist: container.querySelector("#billTypist").value || "Centre Clerk"
    });
    return lastBundle;
  }

  const prof = () => window.mduPortal?.getProfile() || {};

  function renderSingleCat(list, heading) {
    activeOrientation = "portrait";
    if (!list.length) { preview.innerHTML = `<p>Is range mein ${heading} ki koi duty nahi hai.</p>`; return; }
    preview.innerHTML = list.map((p) => `
      <div style="border:1px solid #000;padding:12px;margin-bottom:14px;font-family:'Times New Roman',serif;">
        <h4 style="text-align:center;margin:0;">OFFICE OF THE PRINCIPAL ${esc(prof().collegeName || "GOVT. COLLEGE SAMPLA")}</h4>
        <p style="text-align:center;font-size:13px;">Remuneration Bill — <b>${esc(p.name)}</b> (${esc(heading)}) | Centre ${esc(prof().centreCode || "819")}</p>
        <table><thead><tr><th>Sr.</th><th>Date</th><th>Morning</th><th>Evening</th></tr></thead>
          <tbody>${p.rows.map((r, i) => `<tr><td>${i + 1}</td><td>${esc(fmtDate(r.date))}</td><td>${r.morning ? (r.morning.isDouble ? "P*" : "P") : ""}</td><td>${r.evening ? (r.evening.isDouble ? "P*" : "P") : ""}</td></tr>`).join("")}</tbody>
        </table>
        <p><b>Total Duties:</b> ${p.totalDuties} × ₹${p.rate} = <b>₹${p.amount}/-</b> (${esc(p.amountWords)})</p>
      </div>
    `).join("");
  }

  function renderCat2(b) {
    activeOrientation = "landscape";
    const rows = b.category2.rows;
    if (!rows.length) { preview.innerHTML = `<p>Is range mein Category 2 staff ki koi duty nahi mili.</p>`; return; }
    const dHeaders = b.dates.map((d) => `<th>${esc(d.slice(8))}/${esc(d.slice(5, 7))}</th>`).join("");
    const body = rows.map((r) => `
      <tr>
        <td rowspan="2">${r.srNo}</td><td rowspan="2"><b>${esc(r.name)}</b></td><td rowspan="2">${esc(r.role)}</td>
        <td>M</td><td></td>${b.dates.map((d) => `<td>${r.morningMarks[d]?.present ? (r.morningMarks[d].isDouble ? "P*" : "P") : ""}</td>`).join("")}<td></td>
        <td>${r.mSingle}</td><td>${r.mDouble}</td><td><b>${r.mGrand}</b></td>
        <td rowspan="2"><b>${r.totalDuties}</b></td><td rowspan="2">₹${r.rate}</td><td rowspan="2">₹${r.localConveyance}</td><td rowspan="2"><b>₹${r.netPayable}</b></td>
      </tr>
      <tr>
        <td>E</td><td>${r.hasOpening ? "P" : ""}</td>${b.dates.map((d) => `<td>${r.eveningMarks[d]?.present ? (r.eveningMarks[d].isDouble ? "P*" : "P") : ""}</td>`).join("")}<td>${r.hasClosing ? "P" : ""}</td>
        <td>${r.eSingle}</td><td>${r.eDouble}</td><td><b>${r.eGrand}</b></td>
      </tr>
    `).join("");
    preview.innerHTML = `
      <div style="font-family:'Times New Roman',serif;">
        <h4 style="text-align:center;margin:0;">MAHARSHI DAYANAND UNIVERSITY ROHTAK — Consolidated Bill (${esc(prof().centreCode || "819")})</h4>
        <table style="font-size:11px;">
          <thead><tr><th>Sr</th><th>Name</th><th>Designation</th><th>S</th><th>Op</th>${dHeaders}<th>Cl</th><th>Sgl</th><th>Dbl</th><th>STot</th><th>M+E</th><th>Rate</th><th>Conv</th><th>Net ₹</th></tr></thead>
          <tbody>${body}<tr><td colspan="${b.dates.length + 12}"><b>Total: Rs. ${esc(b.category2.grandTotalWords)}</b></td><td><b>₹${b.category2.grandTotal}</b></td></tr></tbody>
        </table>
      </div>
    `;
  }

  function renderSeatingBill(b) {
    activeOrientation = "portrait";
    preview.innerHTML = `
      <div style="font-family:'Times New Roman',serif;">
        <h4 style="text-align:center;margin:0;">Seating Plan Typing Remuneration Bill (₹30 up to 200 / ₹50 above 200)</h4>
        <table><thead><tr><th>Date</th><th>M Strength</th><th>E Strength</th><th>M Amt</th><th>E Amt</th><th>Total ₹</th></tr></thead>
        <tbody>${b.seatingBill.rows.map((r) => `<tr><td>${esc(fmtDate(r.date))}</td><td>${r.mStrength}</td><td>${r.eStrength}</td><td>${r.mAmount}</td><td>${r.eAmount}</td><td><b>${r.totalAmount}</b></td></tr>`).join("")}
        <tr><td colspan="5"><b>Grand Total (${esc(b.seatingBill.grandTotalWords)})</b></td><td><b>₹${b.seatingBill.grandTotal}/-</b></td></tr></tbody></table>
      </div>
    `;
  }

  function renderBenSheet(b) {
    activeOrientation = "portrait";
    preview.innerHTML = `
      <div style="font-family:'Times New Roman',serif;">
        <h4 style="text-align:center;margin:0;">Beneficiary ID Summary Sheet — ${esc(prof().collegeName || "GOVT. COLLEGE SAMPLA")}</h4>
        <table><thead><tr><th>Sr.</th><th>Name</th><th>Designation</th><th>Amount ₹</th><th>Beneficiary ID</th></tr></thead>
        <tbody>${b.beneficiarySummary.rows.map((r, i) => `<tr><td>${i + 1}</td><td><b>${esc(r.name)}</b></td><td>${esc(r.designation)}</td><td><b>${r.amount}</b></td><td>${esc(r.beneficiaryId || "-")}</td></tr>`).join("")}
        <tr><td colspan="3"><b>Total</b></td><td><b>₹${b.beneficiarySummary.grandTotal}/-</b></td><td></td></tr></tbody></table>
      </div>
    `;
  }

  container.querySelector("#billLoadDatesBtn").addEventListener("click", loadDates);
  container.querySelector("#btnCat1").addEventListener("click", () => renderSingleCat(compute().category1, "Supdt.-in-Chief"));
  container.querySelector("#btnCat2").addEventListener("click", () => renderCat2(compute()));
  container.querySelector("#btnCat3").addEventListener("click", () => renderSingleCat(compute().category3, "Clerk-in-Chief"));
  container.querySelector("#btnSeatBill").addEventListener("click", () => renderSeatingBill(compute()));
  container.querySelector("#btnBenSheet").addEventListener("click", () => renderBenSheet(compute()));

  container.querySelector("#btnBillPrint").addEventListener("click", () => {
    const html = preview.innerHTML;
    if (!html) return setErr("Pehle koi bill generate karein.");
    const w = window.open("", "_blank");
    w.document.write(`<!DOCTYPE html><html><head><title>MDU Bill Print</title><style>
      @page { size: A4 ${activeOrientation}; margin: 8mm; }
      body { font-family: "Times New Roman", serif; color: #000; }
      table { width: 100%; border-collapse: collapse; font-size: 11px; }
      th, td { border: 1px solid #000; padding: 4px; text-align: center; }
    </style></head><body>${html}<script>setTimeout(()=>window.print(),300)<\/script></body></html>`);
    w.document.close();
  });

  container.querySelector("#btnBillExcel").addEventListener("click", () => {
    if (typeof window.XLSX === "undefined") return setErr("SheetJS (XLSX) load nahi hui.");
    const b = compute();
    const wb = window.XLSX.utils.book_new();
    const cat2Aoa = [["Sr", "Name", "Role", "Total Duties", "Rate", "Conv", "Net Payable"],
      ...b.category2.rows.map((r) => [r.srNo, r.name, r.role, r.totalDuties, r.rate, r.localConveyance, r.netPayable])];
    window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(cat2Aoa), "Consolidated_Bill");
    const benAoa = [["Sr", "Name", "Designation", "Amount", "Beneficiary ID"],
      ...b.beneficiarySummary.rows.map((r, i) => [i + 1, r.name, r.designation, r.amount, r.beneficiaryId])];
    window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(benAoa), "Beneficiary_Summary");
    window.XLSX.writeFile(wb, `MDU_Bills_${b.fromDate}_to_${b.toDate}.xlsx`);
  });

  const unsub = subscribeBillingDataSource((data) => {
    dutyRecords = data.dutyRecords || [];
    staffMaster = data.staffMaster || [];
    fillDropdowns();
  });

  return () => unsub?.();
}
