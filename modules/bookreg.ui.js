import {
  subscribeBookRegisters,
  addReceiptBatch,
  deleteReceiptBatch,
  saveCentreRegisterEntry,
  deleteCentreRegisterEntry,
  saveEc2mSummary
} from "../services/bookreg.service.js";
import { normalizeDateISO } from "../services/seating.service.js";

function esc(v) {
  return String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function fmtDate(iso) {
  const p = String(iso || "").split("-");
  return p.length === 3 && p[0].length === 4 ? `${p[2]}-${p[1]}-${p[0]}` : iso || "";
}

export function mountBookRegister(container, { frame }) {
  let state = { batches: [], centreRows: [], ec2mRows: [] };
  const defDate = normalizeDateISO(frame?.date) || new Date().toISOString().slice(0, 10);

  container.innerHTML = `
    <div class="subbox">
      <h3 style="margin:0 0 8px 0;">8. Answer-Book Registers &amp; Ec-2(m) Statement</h3>
      <div class="subtabs">
        <button type="button" class="subtab active" data-t="batches">Receipt Batches</button>
        <button type="button" class="subtab" data-t="centre">Centre Register</button>
        <button type="button" class="subtab" data-t="ec2m">Ec-2(m) Statement</button>
      </div>
    </div>

    <div id="brErr" class="err"></div>
    <div id="brOk" class="ok"></div>

    <div id="brTab_batches" class="subbox">
      <div class="row">
        <input type="date" id="bDate" value="${defDate}" />
        <select id="bShift"><option value="Morning">Morning</option><option value="Evening">Evening</option></select>
        <input type="number" id="bQty" placeholder="Qty (e.g. 5000)" style="width:130px;" />
        <input id="bRef" placeholder="Challan / Ref" style="width:140px;" />
        <input id="bSerial" placeholder="Serial Range" style="width:150px;" />
        <button type="button" id="bSaveBtn">Add Batch</button>
      </div>
      <div id="bTable" style="overflow:auto;margin-top:8px;"></div>
    </div>

    <div id="brTab_centre" class="subbox hidden">
      <div class="row">
        <input type="date" id="cDate" value="${defDate}" />
        <select id="cShift"><option value="Morning">Morning</option><option value="Evening">Evening</option></select>
        <input type="number" id="cOpen" placeholder="Opening" value="0" style="width:90px;" />
        <input type="number" id="cRec" placeholder="Received" value="0" style="width:90px;" />
        <input type="number" id="cApp" placeholder="Appeared" value="0" style="width:90px;" />
        <input type="number" id="cCons" placeholder="Consumed" value="0" style="width:90px;" />
        <input id="cRange" placeholder="Serial Range" style="width:130px;" />
        <input type="number" id="cDmg" placeholder="Dmg" value="0" style="width:70px;" />
        <input type="number" id="cRet" placeholder="Returned" value="0" style="width:85px;" />
        <button type="button" id="cSaveBtn">Save Entry</button>
      </div>
      <div id="cTable" style="overflow:auto;margin-top:8px;"></div>
    </div>

    <div id="brTab_ec2m" class="subbox hidden">
      <div class="row">
        <input id="eStation" value="Sampla (Rohtak)" placeholder="Station" />
        <input id="eBuilding" value="Govt. College Sampla" placeholder="Building" />
        <input id="eSession" value="Dec 2026" placeholder="Session" style="width:110px;" />
      </div>
      <div class="row" style="margin-top:8px;">
        <input type="number" id="eS36" placeholder="36p Open" value="0" style="width:95px;" />
        <input type="number" id="eR36" placeholder="36p Rec" value="0" style="width:95px;" />
        <input type="number" id="eC36" placeholder="36p Cons" value="0" style="width:95px;" />
        <input type="number" id="eT36" placeholder="36p Trf" value="0" style="width:95px;" />
        <input type="number" id="eD36" placeholder="36p Dmg" value="0" style="width:95px;" />
        <button type="button" id="eSaveBtn">Save Ec-2(m)</button>
        <button type="button" id="ePrintBtn" class="warn">Print Ec-2(m)</button>
      </div>
      <div id="ePreview" style="margin-top:10px;background:#fff;padding:10px;"></div>
    </div>
  `;

  const setErr = (m) => { container.querySelector("#brErr").textContent = m || ""; if (m) container.querySelector("#brOk").textContent = ""; };
  const setOk = (m) => { container.querySelector("#brOk").textContent = m || ""; if (m) container.querySelector("#brErr").textContent = ""; };

  container.querySelectorAll(".subtab").forEach((btn) =>
    btn.addEventListener("click", () => {
      container.querySelectorAll(".subtab").forEach((b) => b.classList.toggle("active", b === btn));
      ["batches", "centre", "ec2m"].forEach((t) =>
        container.querySelector(`#brTab_${t}`).classList.toggle("hidden", t !== btn.dataset.t)
      );
    })
  );

  function render() {
    container.querySelector("#bTable").innerHTML = `
      <table><thead><tr><th>Date</th><th>Shift</th><th>Qty</th><th>Challan/Ref</th><th>Serial Range</th><th>Action</th></tr></thead>
      <tbody>${state.batches.map((b) => `<tr><td>${esc(fmtDate(b.date))}</td><td>${esc(b.shift)}</td><td><b>${b.qty}</b></td><td>${esc(b.challanRef)}</td><td>${esc(b.serialRange)}</td><td><button type="button" class="ghost b-del" data-id="${b.id}">Del</button></td></tr>`).join("") || '<tr><td colspan="6">No batches yet.</td></tr>'}</tbody></table>
    `;
    container.querySelectorAll(".b-del").forEach((b) => b.addEventListener("click", () => deleteReceiptBatch(b.dataset.id)));

    container.querySelector("#cTable").innerHTML = `
      <table><thead><tr><th>Date</th><th>Shift</th><th>Open</th><th>Rec</th><th>Total</th><th>App</th><th>Cons</th><th>Dmg</th><th>Closing</th><th>Ret</th><th>Action</th></tr></thead>
      <tbody>${state.centreRows.map((r) => `<tr><td>${esc(fmtDate(r.date))}</td><td>${esc(r.shift)}</td><td>${r.openingStock}</td><td>${r.received}</td><td><b>${r.totalStock}</b></td><td>${r.appeared}</td><td><b>${r.consumed}</b></td><td>${r.damagedQty}</td><td><b>${r.closingBalance}</b></td><td>${r.returnedQty}</td><td><button type="button" class="ghost c-del" data-id="${r.id}">Del</button></td></tr>`).join("") || '<tr><td colspan="11">No entries yet.</td></tr>'}</tbody></table>
    `;
    container.querySelectorAll(".c-del").forEach((b) => b.addEventListener("click", () => deleteCentreRegisterEntry(b.dataset.id)));

    const latest = state.ec2mRows[0];
    if (latest) {
      container.querySelector("#ePreview").innerHTML = `
        <h4 style="text-align:center;margin:0;">MDU Ec-2(m) — ${esc(latest.building)} (${esc(latest.station)})</h4>
        <table><thead><tr><th>Particulars</th><th>36 Pages</th><th>40 Pages</th><th>Supp.</th></tr></thead>
        <tbody>
          <tr><td>1. Opening Stock</td><td>${latest.stock36}</td><td>${latest.stock40}</td><td>${latest.stockSup}</td></tr>
          <tr><td>2. Received</td><td>${latest.rec36}</td><td>${latest.rec40}</td><td>${latest.recSup}</td></tr>
          <tr><td>3. Consumed</td><td>${latest.cons36}</td><td>${latest.cons40}</td><td>${latest.consSup}</td></tr>
          <tr><td>4. Transferred</td><td>${latest.trans36}</td><td>${latest.trans40}</td><td>${latest.transSup}</td></tr>
          <tr><td>5. Damaged</td><td>${latest.dmg36}</td><td>${latest.dmg40}</td><td>${latest.dmgSup}</td></tr>
          <tr><td><b>6. BALANCE</b></td><td><b>${latest.bal36}</b></td><td><b>${latest.bal40}</b></td><td><b>${latest.balSup}</b></td></tr>
        </tbody></table>
      `;
    }
  }

  container.querySelector("#bSaveBtn").addEventListener("click", async () => {
    try {
      await addReceiptBatch({
        date: container.querySelector("#bDate").value,
        shift: container.querySelector("#bShift").value,
        qty: container.querySelector("#bQty").value,
        challanRef: container.querySelector("#bRef").value,
        serialRange: container.querySelector("#bSerial").value
      });
      setOk("Receipt batch saved.");
    } catch (e) { setErr(e.message); }
  });

  container.querySelector("#cSaveBtn").addEventListener("click", async () => {
    try {
      await saveCentreRegisterEntry({
        date: container.querySelector("#cDate").value,
        shift: container.querySelector("#cShift").value,
        openingStock: container.querySelector("#cOpen").value,
        received: container.querySelector("#cRec").value,
        appeared: container.querySelector("#cApp").value,
        consumed: container.querySelector("#cCons").value,
        serialRange: container.querySelector("#cRange").value,
        damagedQty: container.querySelector("#cDmg").value,
        returnedQty: container.querySelector("#cRet").value
      });
      setOk("Centre Register entry saved.");
    } catch (e) { setErr(e.message); }
  });

  container.querySelector("#eSaveBtn").addEventListener("click", async () => {
    try {
      await saveEc2mSummary({
        station: container.querySelector("#eStation").value,
        building: container.querySelector("#eBuilding").value,
        session: container.querySelector("#eSession").value,
        stock36: container.querySelector("#eS36").value,
        rec36: container.querySelector("#eR36").value,
        cons36: container.querySelector("#eC36").value,
        trans36: container.querySelector("#eT36").value,
        dmg36: container.querySelector("#eD36").value
      });
      setOk("Ec-2(m) summary saved.");
    } catch (e) { setErr(e.message); }
  });

  container.querySelector("#ePrintBtn").addEventListener("click", () => {
    const html = container.querySelector("#ePreview").innerHTML;
    if (!html) return;
    const w = window.open("", "_blank");
    w.document.write(`<!DOCTYPE html><html><head><title>Ec-2(m)</title><style>@page{size:A4 portrait;margin:12mm;}table{width:100%;border-collapse:collapse;}th,td{border:1px solid #000;padding:6px;text-align:center;}</style></head><body>${html}<script>setTimeout(()=>window.print(),300)<\/script></body></html>`);
    w.document.close();
  });

  const unsub = subscribeBookRegisters((data) => { state = data; render(); });
  return () => unsub?.();
}
