import { rtdb } from "../config/firebase-config.js";
import { ref, push, remove, set } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { getMyCentreCode, subscribeCenterSection } from "./center-db.service.js";
import { normalizeDateISO } from "./seating.service.js";
import { normShift } from "./master-control.service.js";

function toList(obj = {}) {
  return Object.entries(obj || {}).map(([id, data]) => ({
    id,
    ...(typeof data === "object" && data !== null ? data : { value: data })
  }));
}

export function subscribeBookRegisters(callback) {
  let batches = null, centreRows = null, ec2mRows = null;
  const emit = () => callback({
    batches: toList(batches).sort((a, b) => String(a.date || "").localeCompare(String(b.date || ""))),
    centreRows: toList(centreRows),
    ec2mRows: toList(ec2mRows)
  });
  const u1 = subscribeCenterSection("bookReceipts", (r) => { batches = r || null; emit(); });
  const u2 = subscribeCenterSection("centreBookRegister", (r) => { centreRows = r || null; emit(); });
  const u3 = subscribeCenterSection("ec2mStatement", (r) => { ec2mRows = r || null; emit(); });
  return () => { u1?.(); u2?.(); u3?.(); };
}

export async function addReceiptBatch(batch) {
  const centreCode = await getMyCentreCode();
  const payload = {
    date: normalizeDateISO(batch.date),
    shift: normShift(batch.shift || "Morning"),
    qty: Number(batch.qty) || 0,
    challanRef: String(batch.challanRef || "").trim(),
    serialRange: String(batch.serialRange || "").trim(),
    updatedAt: new Date().toISOString()
  };
  await push(ref(rtdb, `centers/${centreCode}/bookReceipts`), payload);
}

export async function deleteReceiptBatch(id) {
  const centreCode = await getMyCentreCode();
  await remove(ref(rtdb, `centers/${centreCode}/bookReceipts/${id}`));
}

export async function saveCentreRegisterEntry(entry) {
  const centreCode = await getMyCentreCode();
  const open = Number(entry.openingStock) || 0;
  const rec = Number(entry.received) || 0;
  const tot = open + rec;
  const cons = Number(entry.consumed) || 0;
  const dmg = Number(entry.damagedQty) || 0;
  const ret = Number(entry.returnedQty) || 0;
  const closing = tot - cons - dmg - ret;
  const payload = {
    date: normalizeDateISO(entry.date),
    shift: normShift(entry.shift || "Morning"),
    folioNo: String(entry.folioNo || "01").trim(),
    openingStock: open,
    received: rec,
    totalStock: tot,
    appeared: Number(entry.appeared) || 0,
    consumed: cons,
    serialRange: String(entry.serialRange || "").trim(),
    damagedQty: dmg,
    closingBalance: closing,
    returnedQty: ret,
    updatedAt: new Date().toISOString()
  };
  if (entry.id) await set(ref(rtdb, `centers/${centreCode}/centreBookRegister/${entry.id}`), payload);
  else await push(ref(rtdb, `centers/${centreCode}/centreBookRegister`), payload);
}

export async function deleteCentreRegisterEntry(id) {
  const centreCode = await getMyCentreCode();
  await remove(ref(rtdb, `centers/${centreCode}/centreBookRegister/${id}`));
}

export async function saveEc2mSummary(payload) {
  const centreCode = await getMyCentreCode();
  const s36 = Number(payload.stock36) || 0, r36 = Number(payload.rec36) || 0, c36 = Number(payload.cons36) || 0, t36 = Number(payload.trans36) || 0, d36 = Number(payload.dmg36) || 0;
  const s40 = Number(payload.stock40) || 0, r40 = Number(payload.rec40) || 0, c40 = Number(payload.cons40) || 0, t40 = Number(payload.trans40) || 0, d40 = Number(payload.dmg40) || 0;
  const sSup = Number(payload.stockSup) || 0, rSup = Number(payload.recSup) || 0, cSup = Number(payload.consSup) || 0, tSup = Number(payload.transSup) || 0, dSup = Number(payload.dmgSup) || 0;
  const clean = {
    station: String(payload.station || "Sampla (Rohtak)").trim(),
    building: String(payload.building || "Govt. College Sampla").trim(),
    session: String(payload.session || "Dec 2026").trim(),
    stock36: s36, rec36: r36, cons36: c36, trans36: t36, dmg36: d36, bal36: (s36 + r36) - c36 - t36 - d36,
    stock40: s40, rec40: r40, cons40: c40, trans40: t40, dmg40: d40, bal40: (s40 + r40) - c40 - t40 - d40,
    stockSup: sSup, recSup: rSup, consSup: cSup, transSup: tSup, dmgSup: dSup, balSup: (sSup + rSup) - cSup - tSup - dSup,
    remarks: String(payload.remarks || "").trim(),
    updatedAt: new Date().toISOString()
  };
  await set(ref(rtdb, `centers/${centreCode}/ec2mStatement/latest`), clean);
}
