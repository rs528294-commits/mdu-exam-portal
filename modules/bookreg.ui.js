import {
  loadAllBookRegisters,
  saveBookReceiptBatch,
  deleteBookReceiptBatch,
  saveChiefBookRow,
  saveCentreBookRow,
  saveEc2mSummaryRow,
  deleteBookRegisterRow,
  autoSyncAnswerBooksFromMemo
} from "../services/bookreg.service.js";
import { normDateISO } from "../services/center-db.service.js";

function esc(v) {
  return String(v ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function mountBookRegister(container, { username, frame }) {
  const baseDate = normDateISO(frame?.date) || new Date().toISOString().slice(0, 10);
  let cache = { chiefRows: [], centreRows: [], ec2mRows: [], batches: [] };
  let activeTab = "centre";

  container.innerHTML = `
    <div class="subbox row" style="justify-content:space-between;">
      <div>
        <h3 style="margin:0;">8. MDU Answer-Book Registers &amp; Ec-2(m) Hub</h3>
        <small style="color:#475569;">Multi-batch receipts, Chief/Centre registers, Ec-2(m), Auto-Sync &amp; Print.</small>
      </div>
      <div class="row">
        <button type="button" class="ghost abr-tab" data-t="chief">1. Chief Register</button>
        <button type="button" class="secondary abr-tab" data-t="centre">2. Centre Register</button>
        <button type="button" class="ghost abr-tab" data-t="ec2m">3. Ec-2(m)</button>
        <button type="button" id="abrToggleBatchBtn" class="ghost">📦 Receipt Batches</button>
        <button type="button" id="abrSyncBtn" class="warn">⚡ Auto-Sync Memo</button>
        <button type="button" id="abrRefreshBtn" class="ghost">Refresh</button>
      </div>
    </div>

    <div id="abrMsg" class="ok"></div>
    <div id="abrErr" class="err"></div>

    <div id="abrBatchBox" class="subbox hidden">
      <strong>Answer-Book Receipt Batches</strong>
      <input type="hidden" id="batchId" />
      <div class="row" style="margin:8px 0;">
        <input type="date" id="batchDate" value="${esc(baseDate)}" />
        <select id="batchShift"><option value="Morning">Morning</option><option value="Evening">Evening</option></select>
        <input type="number" id="batchQty" placeholder="Qty (e.g. 5000)" style="width:130px;" />
        <input type="text" id="batchRef" placeholder="Challan / Ref" style="width:140px;" />
        <input type="text" id="batchSerial" placeholder="Serial Range" style="width:150px;" />
        <button type="button" id="batchSaveBtn">Save Batch</button>
      </div>
      <div id="abrBatchTable"></div>
    </div>

    <!-- CHIEF -->
    <div id="abrPaneChief" class="hidden">
      <div class="subbox row">
        <input type="hidden" id="chfId" />
        <input id="chfSession" placeholder="Session" style="width:110px;" />
        <input id="chfFolio" placeholder="Folio" style="width:80px;" />
        <input id="chfOpenA" type="number" placeholder="Open (A)" style="width:100px;" />
        <input id="chfRecB" type="number" placeholder="Rec (B)" style="width:100px;" />
        <input id="chfRef" placeholder="Challan / Ref" style="width:140px;" />
        <input id="chfIssued" type="number" placeholder="Issued" style="width:100px;" />
        <input id="chfIssuedSer" placeholder="Issued Serials" style="width:140px;" />
        <input id="chfDmgQty" type="number" placeholder="Dmg Qty" style="width:90px;" />
        <input id="chfDmgSer" placeholder="Dmg Serials" style="width:120px;" />
        <button type="button" id="chfSaveBtn">Save Chief</button>
      </div>
      <div id="abrChiefBox"></div>
    </div>

    <!-- CENTRE -->
    <div id="abrPaneCentre">
      <div class="subbox row">
        <input type="hidden" id="ctrId" />
        <input id="ctrSession" placeholder="Session" style="width:110px;" />
        <input id="ctrFolio" placeholder="Folio" style="width:80px;" />
        <input type="date" id="ctrDate" value="${esc(baseDate)}" />
        <select id="ctrShift"><option value="Morning">Morning</option><option value="Evening">Evening</option></select>
        <input id="ctrOpen" type="number" placeholder="Opening" style="width:100px;" />
        <input id="ctrRec" type="number" placeholder="Received" style="width:100px;" />
        <input id="ctrRef" placeholder="Chief Ref" style="width:120px;" />
        <input id="ctrApp" type="number" placeholder="Appeared" style="width:95px;" />
        <input id="ctrCons" type="number" placeholder="Consumed" style="width:100px;" />
        <input id="ctrRange" placeholder="Serial Range" style="width:140px;" />
        <input id="ctrDmg" type="number" placeholder="Dmg Qty" style="width:85px;" />
        <input id="ctrRet" type="number" placeholder="Ret Qty" style="width:85px;" />
        <button type="button" id="ctrSaveBtn">Save Centre</button>
      </div>
      <div id="abrCentreBox"></div>
    </div>

    <!-- EC-2(m) -->
    <div id="abrPaneEc2m" class="hidden">
      <div class="subbox row">
        <input type="hidden" id="ecId" />
        <input id="ecSession" placeholder="Session" style="width:120px;" />
        <input id="ecStation" value="Sampla (Rohtak)" placeholder="Station" style="width:150px;" />
        <input id="ecBuilding" value="Govt. College Sampla" placeholder="Building" style="width:180px;" />
        <input id="ecS36" type="number" placeholder="36p Open" style="width:95px;" />
        <input id="ecR36" type="number" placeholder="36p Rec" style="width:95px;" />
        <input id="ecC36" type="number" placeholder="36p Cons" style="width:95px;" />
        <input id="ecD36" type="number" placeholder="36p Dmg" style="width:95px;" />
        <input id="ecRemarks" placeholder="Remarks" style="width:180px;" />
        <button type="button" id="ecSaveBtn">Save Ec-2(m)</button>
      </div>
      <div id="abrEc2mBox"></div>
    </div>

    <div class="row" style="justify-content:flex-end;margin-top:10px;">
      <button type="button" id="abrPrintBtn" class="secondary">Print Active Register</button>
    </div>
  `;

  const setOk = (m) => { container.querySelector("#abrMsg").textContent = m || ""; container.querySelector("#abrErr").textContent = ""; };
  const setErr = (m) => { container.querySelector("#abrErr").textContent = m || ""; container.querySelector("#abrMsg").textContent = ""; };

  function showTab(t) {
    activeTab = t;
    container.querySelector("#abrPaneChief").classList.toggle("hidden", t !== "chief");
    container.querySelector("#abrPaneCentre").classList.toggle("hidden", t !== "centre");
    container.querySelector("#abrPaneEc2m").classList.toggle("hidden", t !== "ec2m");
  }

  function renderAll() {
    container.querySelector("#abrBatchTable").innerHTML = `<table><thead><tr><th>Date</th><th>Shift</th><th>Qty</th><th>Ref</th><th>Serials</th><th>Action</th></tr></thead><tbody>${
      (cache.batches || []).map((b) => `<tr><td>${esc(b.date)}</td><td>${esc(b.shift)}</td><td><b>${b.qty}</b></td><td>${esc(b.challanRef)}</td><td>${esc(b.serialRange)}</td><td><button type="button" class="ghost b-del" data-id="${esc(b.id)}">Del</button></td></tr>`).join("") || `<tr><td colspan="6">No batches.</td></tr>`
    }</tbody></table>`;
    container.querySelectorAll(".b-del").forEach((btn) => btn.addEventListener("click", async () => {
      await deleteBookReceiptBatch(btn.dataset.id);
      await refresh();
      setOk("Batch deleted.");
    }));

    const mkTable = (type, headers, rows, colsIdx) => `<table><thead><tr>${headers.map((h) => `<th>${esc(h)}</th>`).join("")}<th>Action</th></tr></thead><tbody>${
      rows.map((obj) => `<tr>${colsIdx.map((i) => `<td>${esc(obj.vals?.[i] ?? "")}</td>`).join("")}<td><button type="button" class="ghost r-del" data-t="${type}" data-id="${esc(obj.id)}">Del</button></td></tr>`).join("") || `<tr><td colspan="${headers.length + 1}">No entries.</td></tr>`
    }</tbody></table>`;

    container.querySelector("#abrChiefBox").innerHTML = mkTable("chief", ["Entry", "Open", "Rec", "Ref", "Total", "Issued", "Serials", "Dmg", "Closing"], cache.chiefRows, [4, 5, 6, 7, 8, 10, 11, 12, 14]);
    container.querySelector("#abrCentreBox").innerHTML = mkTable("centre", ["Date/Shift", "Open", "Rec", "Total", "App", "Cons", "Range", "Dmg", "Closing", "Ret"], cache.centreRows, [5, 6, 7, 9, 10, 11, 12, 13, 14, 15]);
    container.querySelector("#abrEc2mBox").innerHTML = mkTable("ec2m", ["Session", "36p Open", "36p Rec", "36p Cons", "36p Dmg", "36p Bal", "Remarks"], cache.ec2mRows, [4, 5, 6, 7, 9, 10, 23]);

    container.querySelectorAll(".r-del").forEach((btn) => btn.addEventListener("click", async () => {
      await deleteBookRegisterRow(btn.dataset.t, btn.dataset.id);
      await refresh();
      setOk("Row deleted.");
    }));
  }

  async function refresh() {
    cache = await loadAllBookRegisters(username);
    renderAll();
  }

  container.querySelectorAll(".abr-tab").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.t)));
  container.querySelector("#abrToggleBatchBtn").addEventListener("click", () => container.querySelector("#abrBatchBox").classList.toggle("hidden"));
  container.querySelector("#abrRefreshBtn").addEventListener("click", refresh);

  container.querySelector("#batchSaveBtn").addEventListener("click", async () => {
    const res = await saveBookReceiptBatch(username, {
      id: container.querySelector("#batchId").value,
      date: container.querySelector("#batchDate").value,
      shift: container.querySelector("#batchShift").value,
      qty: container.querySelector("#batchQty").value,
      challanRef: container.querySelector("#batchRef").value,
      serialRange: container.querySelector("#batchSerial").value
    });
    if (!res.success) return setErr(res.msg);
    container.querySelector("#batchId").value = "";
    await refresh();
    setOk(res.msg);
  });

  container.querySelector("#chfSaveBtn").addEventListener("click", async () => {
    const res = await saveChiefBookRow(username, {
      id: container.querySelector("#chfId").value,
      session: container.querySelector("#chfSession").value,
      folioNo: container.querySelector("#chfFolio").value,
      openingA: container.querySelector("#chfOpenA").value,
      receivedB: container.querySelector("#chfRecB").value,
      challanRef: container.querySelector("#chfRef").value,
      issuedQty: container.querySelector("#chfIssued").value,
      issuedSerials: container.querySelector("#chfIssuedSer").value,
      damagedQty: container.querySelector("#chfDmgQty").value,
      damagedSerials: container.querySelector("#chfDmgSer").value
    });
    await refresh();
    setOk(res.msg);
  });

  container.querySelector("#ctrSaveBtn").addEventListener("click", async () => {
    const res = await saveCentreBookRow(username, {
      id: container.querySelector("#ctrId").value,
      session: container.querySelector("#ctrSession").value,
      folioNo: container.querySelector("#ctrFolio").value,
      date: container.querySelector("#ctrDate").value,
      shift: container.querySelector("#ctrShift").value,
      openingStock: container.querySelector("#ctrOpen").value,
      received: container.querySelector("#ctrRec").value,
      chiefRef: container.querySelector("#ctrRef").value,
      appeared: container.querySelector("#ctrApp").value,
      consumed: container.querySelector("#ctrCons").value,
      serialRange: container.querySelector("#ctrRange").value,
      damagedQty: container.querySelector("#ctrDmg").value,
      returnedQty: container.querySelector("#ctrRet").value
    });
    await refresh();
    setOk(res.msg);
  });

  container.querySelector("#ecSaveBtn").addEventListener("click", async () => {
    const res = await saveEc2mSummaryRow(username, {
      id: container.querySelector("#ecId").value,
      session: container.querySelector("#ecSession").value,
      station: container.querySelector("#ecStation").value,
      building: container.querySelector("#ecBuilding").value,
      stock36: container.querySelector("#ecS36").value,
      rec36: container.querySelector("#ecR36").value,
      cons36: container.querySelector("#ecC36").value,
      dmg36: container.querySelector("#ecD36").value,
      remarks: container.querySelector("#ecRemarks").value
    });
    await refresh();
    setOk(res.msg);
  });

  container.querySelector("#abrSyncBtn").addEventListener("click", async () => {
    const open36 = prompt("Opening Stock (36-page) for Auto-Sync:", "0");
    if (open36 === null) return;
    const startSer = prompt("Start Serial No. (optional):", "0");
    const res = await autoSyncAnswerBooksFromMemo({
      username,
      openingStock36: Number(open36) || 0,
      startSerialNo: Number(startSer) || 0,
      sessionTitle: container.querySelector("#ctrSession").value || "Dec 2026",
      folioNo: container.querySelector("#ctrFolio").value || "01",
      chiefRef: container.querySelector("#ctrRef").value || ""
    });
    if (!res.success) return setErr(res.msg);
    await refresh();
    setOk(`Synced ${res.shiftsSynced} shifts | Consumed: ${res.totalConsumed} | Closing: ${res.finalClosing}`);
  });

  container.querySelector("#abrPrintBtn").addEventListener("click", () => {
    const boxId = activeTab === "chief" ? "#abrChiefBox" : activeTab === "ec2m" ? "#abrEc2mBox" : "#abrCentreBox";
    const html = container.querySelector(boxId)?.innerHTML || "";
    const w = window.open("", "_blank");
    w.document.write(`<!DOCTYPE html><html><head><title>Register</title><style>@page{size:A4 landscape;margin:8mm;}body{font-family:"Times New Roman",serif;color:#000;}table{width:100%;border-collapse:collapse;font-size:11px;text-align:center;}th,td{border:1.5px solid #000;padding:4px;}</style></head><body>${html}<script>setTimeout(()=>window.print(),300)<\/script></body></html>`);
    w.document.close();
  });

  refresh();
  return () => {};
}
