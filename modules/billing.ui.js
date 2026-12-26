import {
  loadBillingDatesAndStaff,
  generateAllCategoryBills,
  loadBeneficiarySummary
} from "../services/billing.service.js";
import { normDateISO, isTruthy, makeFrameKey } from "../services/center-db.service.js";
import { subscribeCenterSection } from "../services/center-db.service.js";
import { saveFrameModuleLock } from "../services/master-control.service.js";

function esc(v) {
  return String(v ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function fmtDMY(iso) {
  const p = String(iso || "").split("-");
  return p.length === 3 && p[0].length === 4 ? `${p[2]}-${p[1]}-${p[0]}` : iso || "";
}

function fmtDM(iso) {
  const p = String(iso || "").split("-");
  return p.length === 3 && p[0].length === 4 ? `${p[2]}-${p[1]}` : iso || "";
}

export function mountBillingModule(container, { username, frame }) {
  const baseDate = normDateISO(frame?.date) || new Date().toISOString().slice(0, 10);
  const activeShift = frame?.shift || "Morning";
  let isLocked = false;
  let lastBundle = null;
  let printOrient = "landscape";
  let unsubLocks = null;
  let destroyed = false;

  container.innerHTML = `
    <div class="subbox row" style="justify-content:space-between;">
      <div class="row">
        <h3 style="margin:0;">5. 3-Category Remuneration &amp; Billing Engine</h3>
        <span id="billLockBadge" class="badge badge-base">Unlocked</span>
      </div>
      <button type="button" id="billLockBtn" class="warn">Lock Module</button>
    </div>

    <div id="billErr" class="err"></div>

    <div class="subbox row" style="align-items:flex-end;">
      <div><label class="small fw-bold">From Date:</label><input id="billFrom" type="date" value="${esc(baseDate)}" /></div>
      <div><label class="small fw-bold">To Date:</label><input id="billTo" type="date" value="${esc(baseDate)}" /></div>
      <div><label class="small fw-bold">Session Title:</label><input id="billTitle" type="text" value="UG/PG Dec-2026" style="width:155px;" /></div>
      <div><label class="small fw-bold">Seating Typist:</label><input id="billTypist" type="text" placeholder="Sh. Anand Singh" style="width:165px;" /></div>
      <button type="button" id="billLoadDatesBtn" class="secondary">Load Saved Dates</button>
    </div>

    <div class="subbox">
      <label class="small fw-bold"><input type="checkbox" id="billIncOC" checked /> Include Opening (1) &amp; Closing (1) Duty</label>
      <div class="row" style="margin-top:8px;">
        <select id="billOpenCs"><option value="__AUTO__">Auto Opening CS</option><option value="__NONE__">Skip</option></select>
        <select id="billCloseCs"><option value="__AUTO__">Auto Closing CS</option><option value="__NONE__">Skip</option></select>
        <select id="billOpenClerk"><option value="__AUTO__">Auto Opening Clerk</option><option value="__NONE__">Skip</option></select>
        <select id="billCloseClerk"><option value="__AUTO__">Auto Closing Clerk</option><option value="__NONE__">Skip</option></select>
      </div>
    </div>

    <div id="billHolidaysBox" class="subbox hidden">
      <div class="row" style="justify-content:space-between;margin-bottom:6px;">
        <strong class="small">Date-wise Double Payment Control:</strong>
        <span id="billDaysBadge" class="badge badge-base">0 Days</span>
      </div>
      <div id="billHolidaysGrid" class="row"></div>
    </div>

    <div class="row" style="margin:10px 0;">
      <button type="button" id="btnCat1">Category 1: Supdt.-in-Chief</button>
      <button type="button" id="btnCat2" class="secondary">Category 2: Consolidated Bill</button>
      <button type="button" id="btnCat3" class="ghost">Category 3: Chief Clerk</button>
      <button type="button" id="btnSeatBill" class="ghost">Seating Typing Bill</button>
      <button type="button" id="btnBenSheet" class="secondary">Beneficiary ID Sheet</button>
      <button type="button" id="btnExcelAll">Download All Excel (.xlsx)</button>
    </div>

    <div id="billWarnBox" class="err hidden"></div>

    <div id="billPreviewCard" class="subbox hidden" style="background:#fff;border-color:#0f172a;">
      <div class="row" style="justify-content:space-between;margin-bottom:8px;">
        <strong id="billPreviewTitle">Bill Preview</strong>
        <div class="row">
          <button type="button" id="billPrintBtn">Print / Save PDF</button>
          <button type="button" id="billExportBtn" class="secondary">Export Excel (.xlsx)</button>
        </div>
      </div>
      <div id="billPreviewArea" style="overflow:auto;color:#000;"></div>
    </div>
  `;

  const setErr = (m) => { container.querySelector("#billErr").textContent = m || ""; };

  function fillDropdowns(bundle) {
    const cs = bundle?.centreSupdts || [];
    const clk = bundle?.centreClerks || [];
    const all = bundle?.allStaff || [];
    const mk = (autoLbl, list) =>
      `<option value="__AUTO__">${autoLbl}</option><option value="__NONE__">-- Skip --</option>` +
      list.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join("") +
      all.filter((n) => !list.includes(n)).map((n) => `<option value="${esc(n)}">${esc(n)} (Sub)</option>`).join("");
    container.querySelector("#billOpenCs").innerHTML = mk("Auto Opening CS", cs);
    container.querySelector("#billCloseCs").innerHTML = mk("Auto Closing CS", cs);
    container.querySelector("#billOpenClerk").innerHTML = mk("Auto Opening Clerk", clk);
    container.querySelector("#billCloseClerk").innerHTML = mk("Auto Closing Clerk", clk);
  }

  function getParams() {
    return {
      username,
      fromDate: container.querySelector("#billFrom").value,
      toDate: container.querySelector("#billTo").value,
      teachingDoubleDates: [...container.querySelectorAll(".b-td:checked")].map((e) => e.value),
      nonTeachingDoubleDates: [...container.querySelectorAll(".b-ntd:checked")].map((e) => e.value),
      includeOpeningClosing: container.querySelector("#billIncOC").checked,
      openingCsName: container.querySelector("#billOpenCs").value,
      closingCsName: container.querySelector("#billCloseCs").value,
      openingClerkName: container.querySelector("#billOpenClerk").value,
      closingClerkName: container.querySelector("#billCloseClerk").value,
      seatingTypist: container.querySelector("#billTypist").value || "Seating Plan"
    };
  }

  function buildCat13Html(bundle, catKey) {
    const list = catKey === "CAT1" ? bundle.category1 : bundle.category3;
    const roleLbl = catKey === "CAT1" ? "Supdt.-in-Chief" : "Clerk-in-Chief";
    if (!list?.length) return `<div class="err">Is date range mein ${roleLbl} ki duty nahi mili.</div>`;
    const prof = window.mduPortal?.getProfile?.() || {};
    const college = (prof.collegeName || "GOVT. COLLEGE SAMPLA").toUpperCase();
    const centre = prof.centreCode || "819";
    return list.map((p) => `
      <div style="border:1.5px solid #000;padding:12px;margin-bottom:14px;font-family:'Times New Roman',serif;">
        <h4 style="text-align:center;margin:0;">OFFICE OF THE PRINCIPAL ${esc(college)}</h4>
        <p style="text-align:center;font-weight:700;">Bill for <u>${esc(p.name)}</u> (${esc(roleLbl)}) | ${esc(fmtDMY(bundle.fromDate))} to ${esc(fmtDMY(bundle.toDate))} | Centre ${esc(centre)}</p>
        <table><thead><tr><th>Sr.</th><th>Date</th><th>Morning</th><th>Evening</th><th>Centres</th></tr></thead><tbody>
          ${p.rows.map((r, i) => `<tr><td>${i + 1}</td><td>${esc(fmtDMY(r.date))}</td><td>${r.morning ? (r.morning.isDouble ? "P (Double)" : "P") : ""}</td><td>${r.evening ? (r.evening.isDouble ? "P (Double)" : "P") : ""}</td><td>${i === 0 ? 1 : ""}</td></tr>`).join("")}
          <tr class="str-subtotal"><td colspan="2">Total</td><td colspan="2">Single: ${p.singleDuties} + Double: ${p.doubleDuties}</td><td>Total: ${p.totalDuties}</td></tr>
        </table>
        <div style="margin-top:8px;font-weight:700;">Amount: ₹${p.amount}/- (Rs. ${esc(p.amountWords)})</div>
      </div>
    `).join("");
  }

  function buildCat2Html(bundle) {
    const rows = bundle.category2?.rows || [];
    if (!rows.length) return `<div class="err">Is date range mein Category 2 staff ki duty nahi mili.</div>`;
    const dates = bundle.dates || [];
    const prof = window.mduPortal?.getProfile?.() || {};
    const college = (prof.collegeName || "GOVT. COLLEGE SAMPLA").toUpperCase();
    const centre = prof.centreCode || "819";
    const title = container.querySelector("#billTitle").value || "UG/PG Dec-2026";

    return `
      <div style="font-family:'Times New Roman',serif;font-size:11px;">
        <h4 style="text-align:center;margin:0;">MAHARSHI DAYANAND UNIVERSITY ROHTAK</h4>
        <div style="font-weight:700;margin:4px 0 6px;">Bill for ${esc(title)} (${esc(fmtDMY(bundle.fromDate))} to ${esc(fmtDMY(bundle.toDate))}) — ${esc(college)} (${esc(centre)})</div>
        <table><thead>
          <tr><th rowspan="2">Sr.</th><th rowspan="2">Name</th><th rowspan="2">Role</th><th rowspan="2">Session</th><th rowspan="2">Open</th><th colspan="${dates.length}">Dates</th><th rowspan="2">Close</th><th rowspan="2">Single</th><th rowspan="2">Double</th><th rowspan="2">Sess Tot</th><th rowspan="2">M+E</th><th rowspan="2">Rate</th><th rowspan="2">Conv.</th><th rowspan="2">Net</th></tr>
          <tr>${dates.map((d) => `<th>${esc(fmtDM(d))}</th>`).join("")}</tr>
        </thead><tbody>
          ${rows.map((r) => `
            <tr>
              <td rowspan="2">${r.srNo}</td><td rowspan="2" style="text-align:left;"><b>${esc(r.name)}</b></td><td rowspan="2">${esc(r.role)}</td>
              <td>Morning</td><td></td>${dates.map((d) => `<td>${r.morningMarks[d]?.present ? (r.morningMarks[d].isDouble ? "P*" : "P") : ""}</td>`).join("")}<td></td><td>${r.mSingle}</td><td>${r.mDouble}</td><td>${r.mGrand}</td>
              <td rowspan="2"><b>${r.totalDuties}</b></td><td rowspan="2">${r.rate}</td><td rowspan="2">${r.localConveyance}</td><td rowspan="2"><b>${r.netPayable}</b></td>
            </tr>
            <tr><td>Evening</td><td>${r.hasOpening ? "P" : ""}</td>${dates.map((d) => `<td>${r.eveningMarks[d]?.present ? (r.eveningMarks[d].isDouble ? "P*" : "P") : ""}</td>`).join("")}<td>${r.hasClosing ? "P" : ""}</td><td>${r.eSingle}</td><td>${r.eDouble}</td><td>${r.eGrand}</td></tr>
          `).join("")}
          <tr class="str-grand"><td colspan="${dates.length + 13}" style="text-align:left;">Total Rs. ${esc(bundle.category2.grandTotalWords)}</td><td>TOTAL</td><td>₹${bundle.category2.grandTotal}</td></tr>
        </tbody></table>
      </div>
    `;
  }

  function buildSeatingBillHtml(bundle) {
    const sb = bundle.seatingBill;
    const typist = container.querySelector("#billTypist").value || "Centre Clerk";
    return `
      <div style="border:1.5px solid #000;padding:12px;font-family:'Times New Roman',serif;">
        <h4 style="text-align:center;margin:0;">Seating Plan Remuneration Bill — ${esc(typist)}</h4>
        <table><thead><tr><th>Date</th><th>Morning Str</th><th>Evening Str</th><th>Morning ₹</th><th>Evening ₹</th><th>Total ₹</th></tr></thead><tbody>
          ${sb.rows.map((r) => `<tr><td>${esc(fmtDMY(r.date))}</td><td>${r.mStrength}</td><td>${r.eStrength}</td><td>${r.mAmount}</td><td>${r.eAmount}</td><td><b>${r.totalAmount}</b></td></tr>`).join("")}
          <tr class="str-grand"><td colspan="5" style="text-align:right;">Total:</td><td>₹${sb.grandTotal}/-</td></tr>
        </tbody></table>
        <div style="margin-top:8px;font-weight:700;">In Words: Rs. ${esc(sb.grandTotalWords)}</div>
      </div>
    `;
  }

  function exportAllExcel() {
    if (!lastBundle || typeof window.XLSX === "undefined") return;
    const wb = window.XLSX.utils.book_new();
    const cat2Rows = lastBundle.category2?.rows || [];
    if (cat2Rows.length) {
      const aoa = [["Sr.", "Name", "Role", "M+E Duty", "Rate", "Conv.", "Net Payable"],
        ...cat2Rows.map((r) => [r.srNo, r.name, r.role, r.totalDuties, r.rate, r.localConveyance, r.netPayable])];
      window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(aoa), "Consolidated_Bill");
    }
    const sRows = lastBundle.seatingBill?.rows || [];
    if (sRows.length) {
      const aoaS = [["Date", "Morning Str", "Evening Str", "Morning Amt", "Evening Amt", "Total"],
        ...sRows.map((r) => [fmtDMY(r.date), r.mStrength, r.eStrength, r.mAmount, r.eAmount, r.totalAmount])];
      window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(aoaS), "Seating_Bill");
    }
    window.XLSX.writeFile(wb, `MDU_Bills_${lastBundle.fromDate}_to_${lastBundle.toDate}.xlsx`);
  }

  async function runBill(mode) {
    setErr("");
    const p = getParams();
    if (!p.fromDate || !p.toDate) return setErr("From Date aur To Date select karein.");
    const res = await generateAllCategoryBills(p);
    if (!res.success) return setErr(res.msg);
    lastBundle = res;
    container.querySelector("#billPreviewCard").classList.remove("hidden");
    const area = container.querySelector("#billPreviewArea");
    if (mode === "CAT1") { printOrient = "portrait"; container.querySelector("#billPreviewTitle").textContent = "Category 1: Supdt.-in-Chief Bill"; area.innerHTML = buildCat13Html(res, "CAT1"); }
    else if (mode === "CAT3") { printOrient = "portrait"; container.querySelector("#billPreviewTitle").textContent = "Category 3: Chief Clerk Bill"; area.innerHTML = buildCat13Html(res, "CAT3"); }
    else if (mode === "SEATING") { printOrient = "portrait"; container.querySelector("#billPreviewTitle").textContent = "Seating Plan Typing Bill"; area.innerHTML = buildSeatingBillHtml(res); }
    else { printOrient = "landscape"; container.querySelector("#billPreviewTitle").textContent = "Category 2: Consolidated Bill"; area.innerHTML = buildCat2Html(res); if (mode === "EXCEL_ALL") exportAllExcel(); }
  }

  container.querySelector("#billLoadDatesBtn").addEventListener("click", async () => {
    setErr("");
    const p = getParams();
    const bundle = await loadBillingDatesAndStaff(p);
    fillDropdowns(bundle);
    const box = container.querySelector("#billHolidaysBox");
    if (!bundle.dates.length) { box.classList.add("hidden"); return setErr("Is range mein koi saved duty nahi mili."); }
    box.classList.remove("hidden");
    container.querySelector("#billDaysBadge").textContent = `${bundle.dates.length} Saved Days`;
    container.querySelector("#billHolidaysGrid").innerHTML = bundle.dates.map((d) => `
      <span class="badge badge-base">${esc(fmtDMY(d.date))}${d.isSunday ? " (Sun)" : ""}
        <label style="margin-left:6px;"><input type="checkbox" class="b-td" value="${esc(d.date)}" ${d.isSunday ? "checked" : ""} /> T-2x</label>
        <label style="margin-left:4px;"><input type="checkbox" class="b-ntd" value="${esc(d.date)}" ${d.isSunday ? "checked" : ""} /> NT-2x</label>
      </span>
    `).join("");
  });

  container.querySelector("#btnCat1").addEventListener("click", () => runBill("CAT1"));
  container.querySelector("#btnCat2").addEventListener("click", () => runBill("CAT2"));
  container.querySelector("#btnCat3").addEventListener("click", () => runBill("CAT3"));
  container.querySelector("#btnSeatBill").addEventListener("click", () => runBill("SEATING"));
  container.querySelector("#btnExcelAll").addEventListener("click", () => runBill("EXCEL_ALL"));
  container.querySelector("#billExportBtn").addEventListener("click", exportAllExcel);

  container.querySelector("#btnBenSheet").addEventListener("click", async () => {
    setErr("");
    const res = await loadBeneficiarySummary(getParams());
    if (!res.success) return setErr(res.msg);
    const warn = container.querySelector("#billWarnBox");
    if (res.sharedIdWarnings?.length) {
      warn.classList.remove("hidden");
      warn.textContent = "Shared Beneficiary ID: " + res.sharedIdWarnings.map((w) => `${w.beneficiaryId} (${w.names.join(", ")})`).join(" | ");
    } else warn.classList.add("hidden");

    printOrient = "portrait";
    container.querySelector("#billPreviewCard").classList.remove("hidden");
    container.querySelector("#billPreviewTitle").textContent = "Beneficiary ID Summary Sheet";
    container.querySelector("#billPreviewArea").innerHTML = `
      <table><thead><tr><th>Sr.</th><th>Name</th><th>Designation</th><th>Amount</th><th>Beneficiary ID</th></tr></thead><tbody>
        ${res.rows.map((r, i) => `<tr><td>${i + 1}</td><td><b>${esc(r.name)}</b></td><td>${esc(r.designation)}</td><td><b>${r.amount}/-</b></td><td>${esc(r.beneficiaryId || "-")}</td></tr>`).join("")}
        <tr class="str-grand"><td colspan="3" style="text-align:right;">Total</td><td>₹${res.grandTotal}/-</td><td></td></tr>
      </tbody></table>
    `;
  });

  container.querySelector("#billPrintBtn").addEventListener("click", () => {
    const html = container.querySelector("#billPreviewArea").innerHTML;
    const w = window.open("", "_blank");
    w.document.write(`<!DOCTYPE html><html><head><title>MDU Bill</title><style>@page{size:A4 ${printOrient};margin:7mm;}body{font-family:"Times New Roman",serif;color:#000;}table{width:100%;border-collapse:collapse;font-size:11px;text-align:center;}th,td{border:1.5px solid #000;padding:3px;}.str-subtotal td{background:#e2e8f0;font-weight:700;}.str-grand td{background:#d1fae5;font-weight:800;}</style></head><body>${html}<script>setTimeout(()=>window.print(),300)<\/script></body></html>`);
    w.document.close();
  });

  container.querySelector("#billLockBtn").addEventListener("click", async () => {
    await saveFrameModuleLock(baseDate, activeShift, "billing", !isLocked, username);
  });

  unsubLocks = subscribeCenterSection("locks", (raw) => {
    if (destroyed) return;
    const fk = makeFrameKey(baseDate, activeShift).toLowerCase();
    const entry = raw && Object.entries(raw).find(([k]) => k.toLowerCase() === fk)?.[1];
    isLocked = isTruthy(entry?.billing ?? entry?.locked);
    container.querySelector("#billLockBadge").textContent = isLocked ? "Locked" : "Unlocked";
    container.querySelector("#billLockBtn").textContent = isLocked ? "Unlock Module" : "Lock Module";
  });

  return () => { destroyed = true; unsubLocks?.(); };
}
