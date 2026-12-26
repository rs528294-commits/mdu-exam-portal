import { ref, get, set, push, remove } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { rtdb } from "../config/firebase-config.js";
import {
  getMyCentreCode,
  getMyUsername,
  normDateISO,
  normShift,
  normUser
} from "./center-db.service.js";
import { loadAnswerSheetDashboard } from "./answersheet.service.js";

function nowStamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getDate())}-${pad(d.getMonth() + 1)}-${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function userMatches(rowUser, targetUser) {
  const r = normUser(rowUser);
  const t = normUser(targetUser);
  if (!t || !r || r === "undefined") return true;
  return r === t;
}

function listFromSnap(snap, targetUser) {
  if (!snap?.exists()) return [];
  const val = snap.val();
  if (!val || typeof val !== "object") return [];
  return Object.entries(val)
    .map(([id, row]) => ({ id, ...(row || {}) }))
    .filter((r) => userMatches(r.username ?? r.Username ?? "", targetUser));
}

export async function loadAllBookRegisters(username = "") {
  const code = await getMyCentreCode();
  const tUser = username || getMyUsername();

  const [chiefSnap, centreSnap, ec2mSnap, batchesSnap] = await Promise.all([
    get(ref(rtdb, `centers/${code}/bookRegister/chief`)).catch(() => null),
    get(ref(rtdb, `centers/${code}/bookRegister/centre`)).catch(() => null),
    get(ref(rtdb, `centers/${code}/bookRegister/ec2m`)).catch(() => null),
    get(ref(rtdb, `centers/${code}/bookRegister/batches`)).catch(() => null)
  ]);

  const chiefRows = listFromSnap(chiefSnap, tUser).map((r) => ({
    id: r.id,
    vals: Array.isArray(r.vals) ? r.vals : [
      r.username || tUser, r.session || "", r.institution || "", r.folioNo || "", r.entryNo || "",
      Number(r.openingA) || 0, Number(r.receivedB) || 0, r.challanRef || "", Number(r.totalAB) || 0,
      r.centreNo || code, Number(r.issuedQty) || 0, r.issuedSerials || "",
      Number(r.damagedQty) || 0, r.damagedSerials || "", Number(r.closing) || 0, r.updatedAt || ""
    ]
  }));

  const centreRows = listFromSnap(centreSnap, tUser).map((r) => ({
    id: r.id,
    vals: Array.isArray(r.vals) ? r.vals : [
      r.username || tUser, r.session || "", r.institution || "", r.centreNo || code, r.folioNo || "",
      r.entryLabel || "", Number(r.openingStock) || 0, Number(r.received) || 0, r.chiefRef || "",
      Number(r.totalStock) || 0, Number(r.appeared) || 0, Number(r.consumed) || 0,
      r.serialRange || "", r.damagedDetail || "0", Number(r.closing) || 0,
      r.returnedDetail || "", r.updatedAt || ""
    ]
  }));

  const ec2mRows = listFromSnap(ec2mSnap, tUser).map((r) => ({
    id: r.id,
    vals: Array.isArray(r.vals) ? r.vals : [
      r.username || tUser, r.centreNo || code, r.station || "Sampla (Rohtak)",
      r.building || "Govt. College Sampla", r.session || "",
      Number(r.stock36) || 0, Number(r.rec36) || 0, Number(r.cons36) || 0, Number(r.trans36) || 0, Number(r.dmg36) || 0, Number(r.bal36) || 0,
      Number(r.stock40) || 0, Number(r.rec40) || 0, Number(r.cons40) || 0, Number(r.trans40) || 0, Number(r.dmg40) || 0, Number(r.bal40) || 0,
      Number(r.stockSup) || 0, Number(r.recSup) || 0, Number(r.consSup) || 0, Number(r.transSup) || 0, Number(r.dmgSup) || 0, Number(r.balSup) || 0,
      r.remarks || "", r.updatedAt || ""
    ]
  }));

  const batches = listFromSnap(batchesSnap, tUser).map((b) => ({
    id: b.id,
    date: normDateISO(b.date),
    shift: normShift(b.shift),
    qty: Number(b.qty) || 0,
    challanRef: String(b.challanRef || "").trim(),
    serialRange: String(b.serialRange || "").trim(),
    remarks: String(b.remarks || "").trim(),
    updatedAt: String(b.updatedAt || "")
  }));

  return { chiefRows, centreRows, ec2mRows, batches };
}

export async function saveBookReceiptBatch(username, batch) {
  const code = await getMyCentreCode();
  const uRaw = String(username || getMyUsername() || "Pawan").trim();
  const date = normDateISO(batch.date);
  const shift = normShift(batch.shift);
  const qty = Number(batch.qty) || 0;
  if (!date || qty <= 0) return { success: false, msg: "Valid Date aur Qty (>0) zaroori hai." };

  const payload = {
    username: uRaw,
    date,
    shift,
    qty,
    challanRef: String(batch.challanRef || "").trim(),
    serialRange: String(batch.serialRange || "").trim(),
    remarks: String(batch.remarks || "").trim(),
    updatedAt: nowStamp()
  };

  if (batch.id) {
    await set(ref(rtdb, `centers/${code}/bookRegister/batches/${batch.id}`), payload);
    return { success: true, msg: "Receipt batch updated!" };
  }
  const newRef = push(ref(rtdb, `centers/${code}/bookRegister/batches`));
  await set(newRef, payload);
  return { success: true, msg: "Receipt batch added!" };
}

export async function deleteBookReceiptBatch(id) {
  if (!id) return { success: false, msg: "Batch ID missing." };
  const code = await getMyCentreCode();
  await remove(ref(rtdb, `centers/${code}/bookRegister/batches/${id}`));
  return { success: true, msg: "Receipt batch deleted!" };
}

export async function saveChiefBookRow(username, payload) {
  const code = await getMyCentreCode();
  const uRaw = String(username || getMyUsername() || "Pawan").trim();
  const openA = Number(payload.openingA) || 0;
  const recB = Number(payload.receivedB) || 0;
  const totalAB = openA + recB;
  const issuedQty = Number(payload.issuedQty) || 0;
  const damagedQty = Number(payload.damagedQty) || 0;
  const closing = totalAB - issuedQty - damagedQty;
  const updatedAt = nowStamp();

  const vals = [
    uRaw, payload.session || "", payload.institution || "", payload.folioNo || "", payload.entryNo || "",
    openA, recB, payload.challanRef || "", totalAB, payload.centreNo || code,
    issuedQty, payload.issuedSerials || "", damagedQty, payload.damagedSerials || "", closing, updatedAt
  ];

  const record = { username: uRaw, vals, updatedAt };
  if (payload.id) {
    await set(ref(rtdb, `centers/${code}/bookRegister/chief/${payload.id}`), record);
    return { success: true, totalAB, closing, msg: "Chief entry updated!" };
  }
  await set(push(ref(rtdb, `centers/${code}/bookRegister/chief`)), record);
  return { success: true, totalAB, closing, msg: "Chief entry saved!" };
}

export async function saveCentreBookRow(username, payload) {
  const code = await getMyCentreCode();
  const uRaw = String(username || getMyUsername() || "Pawan").trim();
  const dStr = normDateISO(payload.date);
  const shift = normShift(payload.shift);
  const entryLabel = payload.entryLabel || (dStr ? `${dStr} / ${shift}` : "");
  const opening = Number(payload.openingStock) || 0;
  const received = Number(payload.received) || 0;
  const totalStock = opening + received;
  const appeared = Number(payload.appeared) || 0;
  const consumed = Number(payload.consumed) || 0;
  const dmgQty = Number(payload.damagedQty) || 0;
  const retQty = Number(payload.returnedQty) || 0;
  const closing = totalStock - consumed - dmgQty - retQty;
  const updatedAt = nowStamp();

  const vals = [
    uRaw, payload.session || "", payload.institution || "", payload.centreNo || code, payload.folioNo || "",
    entryLabel, opening, received, payload.chiefRef || "", totalStock, appeared, consumed,
    payload.serialRange || "", payload.damagedDetail || String(dmgQty), closing, payload.returnedDetail || String(retQty), updatedAt
  ];

  const record = { username: uRaw, vals, updatedAt };
  if (payload.id) {
    await set(ref(rtdb, `centers/${code}/bookRegister/centre/${payload.id}`), record);
    return { success: true, totalStock, closing, msg: "Centre entry updated!" };
  }
  await set(push(ref(rtdb, `centers/${code}/bookRegister/centre`)), record);
  return { success: true, totalStock, closing, msg: "Centre entry saved!" };
}

export async function saveEc2mSummaryRow(username, payload) {
  const code = await getMyCentreCode();
  const uRaw = String(username || getMyUsername() || "Pawan").trim();
  const s36 = Number(payload.stock36) || 0, r36 = Number(payload.rec36) || 0, c36 = Number(payload.cons36) || 0, t36 = Number(payload.trans36) || 0, d36 = Number(payload.dmg36) || 0;
  const b36 = (s36 + r36) - c36 - t36 - d36;
  const s40 = Number(payload.stock40) || 0, r40 = Number(payload.rec40) || 0, c40 = Number(payload.cons40) || 0, t40 = Number(payload.trans40) || 0, d40 = Number(payload.dmg40) || 0;
  const b40 = (s40 + r40) - c40 - t40 - d40;
  const sSup = Number(payload.stockSup) || 0, rSup = Number(payload.recSup) || 0, cSup = Number(payload.consSup) || 0, tSup = Number(payload.transSup) || 0, dSup = Number(payload.dmgSup) || 0;
  const bSup = (sSup + rSup) - cSup - tSup - dSup;
  const updatedAt = nowStamp();

  const vals = [
    uRaw, payload.centreNo || code, payload.station || "Sampla (Rohtak)", payload.building || "Govt. College Sampla", payload.session || "",
    s36, r36, c36, t36, d36, b36,
    s40, r40, c40, t40, d40, b40,
    sSup, rSup, cSup, tSup, dSup, bSup,
    payload.remarks || "", updatedAt
  ];

  const record = { username: uRaw, vals, updatedAt };
  if (payload.id) {
    await set(ref(rtdb, `centers/${code}/bookRegister/ec2m/${payload.id}`), record);
    return { success: true, bal36: b36, bal40: b40, balSup: bSup, msg: "Ec-2(m) updated!" };
  }
  await set(push(ref(rtdb, `centers/${code}/bookRegister/ec2m`)), record);
  return { success: true, bal36: b36, bal40: b40, balSup: bSup, msg: "Ec-2(m) saved!" };
}

export async function deleteBookRegisterRow(sheetType, id) {
  const map = { chief: "chief", centre: "centre", ec2m: "ec2m" };
  const sub = map[sheetType];
  if (!sub || !id) return { success: false, msg: "Invalid record." };
  const code = await getMyCentreCode();
  await remove(ref(rtdb, `centers/${code}/bookRegister/${sub}/${id}`));
  return { success: true, msg: "Entry deleted!" };
}

export async function autoSyncAnswerBooksFromMemo({ username, openingStock36, startSerialNo, sessionTitle, folioNo, chiefRef }) {
  const code = await getMyCentreCode();
  const uRaw = String(username || getMyUsername() || "Pawan").trim();
  const dash = await loadAnswerSheetDashboard({ username: uRaw });
  const shifts = (dash?.shifts || []).slice().sort((a, b) => a.date.localeCompare(b.date) || (a.shift === "Morning" ? -1 : 1));
  if (!shifts.length) return { success: false, msg: "Memos mein koi saved attendance nahi mili." };

  const current = await loadAllBookRegisters(uRaw);
  const recByShift = {};
  let totalRecAll = 0;
  (current.batches || []).forEach((b) => {
    const key = `${b.date} / ${b.shift}`;
    recByShift[key] = recByShift[key] || { qty: 0, refs: [] };
    recByShift[key].qty += Number(b.qty) || 0;
    if (b.challanRef) recByShift[key].refs.push(b.challanRef);
    totalRecAll += Number(b.qty) || 0;
  });

  const existingDmg = {};
  (current.centreRows || []).forEach((obj) => {
    const r = obj.vals || [];
    existingDmg[String(r[5] || "").trim()] = { dmg: String(r[13] || "0"), ret: String(r[15] || "") };
  });

  await remove(ref(rtdb, `centers/${code}/bookRegister/centre`));

  let runningOpen = Number(openingStock36) || 0;
  let curSerial = parseInt(startSerialNo, 10) || 0;
  let totalConsumed = 0;
  let totalDmg = 0;
  const updatedAt = nowStamp();

  for (const sh of shifts) {
    const eLabel = `${sh.date} / ${sh.shift}`;
    const recObj = recByShift[eLabel] || { qty: 0, refs: [] };
    const oldInfo = existingDmg[eLabel] || { dmg: "0", ret: "" };
    const dmgQty = Number((oldInfo.dmg.match(/\d+/) || [0])[0]) || 0;
    const totalStock = runningOpen + recObj.qty;
    const cons = Number(sh.consumed) || 0;
    const closing = totalStock - cons - dmgQty;

    let rangeStr = "";
    if (curSerial > 0 && cons > 0) {
      const endSerial = curSerial + cons - 1;
      rangeStr = `${curSerial} - ${endSerial}`;
      curSerial = endSerial + 1;
    }
    const refCell = recObj.qty > 0 ? `+${recObj.qty}${recObj.refs.length ? ` (${recObj.refs.join(",")})` : ""}` : (chiefRef || "");
    totalConsumed += cons;
    totalDmg += dmgQty;

    const vals = [
      uRaw, sessionTitle || "", "", code, folioNo || "01", eLabel,
      runningOpen, recObj.qty, refCell, totalStock, sh.present, cons,
      rangeStr, oldInfo.dmg || "0", closing, oldInfo.ret || "", updatedAt
    ];
    await set(push(ref(rtdb, `centers/${code}/bookRegister/centre`)), { username: uRaw, vals, updatedAt });
    runningOpen = closing;
  }

  await saveEc2mSummaryRow(uRaw, {
    centreNo: code,
    station: "Sampla (Rohtak)",
    building: "Govt. College Sampla",
    session: sessionTitle || "",
    stock36: Number(openingStock36) || 0,
    rec36: totalRecAll,
    cons36: totalConsumed,
    trans36: 0,
    dmg36: totalDmg,
    remarks: `Batches: ${(current.batches || []).length} | Total Recd: ${totalRecAll} | Dmg: ${totalDmg}`
  });

  return { success: true, shiftsSynced: shifts.length, totalReceived: totalRecAll, totalConsumed, finalClosing: runningOpen };
}
