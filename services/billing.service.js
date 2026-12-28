import { ref, get } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { rtdb } from "../config/firebase-config.js";
import {
  getMyCentreCode,
  getMyUsername,
  normDateISO,
  normShift,
  normUser
} from "./center-db.service.js";

function userMatches(rowUser, targetUser) {
  const r = normUser(rowUser);
  const t = normUser(targetUser);
  if (!t || !r || r === "undefined") return true;
  return r === t;
}

function normName(n) {
  return String(n ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}

export function isSundayISO(isoDate) {
  const p = String(isoDate || "").split("-");
  if (p.length !== 3) return false;
  const dt = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
  return dt.getDay() === 0;
}

export function numberToIndianWords(num) {
  let n = Math.round(Number(num) || 0);
  if (n === 0) return "ZERO ONLY";
  const ones = ["", "ONE", "TWO", "THREE", "FOUR", "FIVE", "SIX", "SEVEN", "EIGHT", "NINE", "TEN",
    "ELEVEN", "TWELVE", "THIRTEEN", "FOURTEEN", "FIFTEEN", "SIXTEEN", "SEVENTEEN", "EIGHTEEN", "NINETEEN"];
  const tens = ["", "", "TWENTY", "THIRTY", "FORTY", "FIFTY", "SIXTY", "SEVENTY", "EIGHTY", "NINETY"];
  const two = (x) => (x < 20 ? ones[x] : tens[Math.floor(x / 10)] + (x % 10 ? " " + ones[x % 10] : ""));
  const three = (x) => (x < 100 ? two(x) : ones[Math.floor(x / 100)] + " HUNDRED" + (x % 100 ? " " + two(x % 100) : ""));
  let out = "";
  const crore = Math.floor(n / 10000000); n %= 10000000;
  const lakh = Math.floor(n / 100000); n %= 100000;
  const thousand = Math.floor(n / 1000); n %= 1000;
  if (crore) out += three(crore) + " CRORE ";
  if (lakh) out += two(lakh) + " LAKH ";
  if (thousand) out += two(thousand) + " THOUSAND ";
  if (n) out += three(n);
  return out.trim() + " ONLY";
}

export function getStandardMduRate(roleStr) {
  const r = String(roleStr || "").toLowerCase().trim();
  if (r.includes("supdt.-in-chief") || r.includes("chief superintendent")) return 250;
  if (r.includes("center superintendent") || r.includes("centre superintendent") || r.includes("centre supdt")) return 250;
  if (r.includes("deputy superintendent") || r.includes("dy. supdt")) return 200;
  if (r.includes("assistant") || r.includes("asstt")) return 175;
  if (r.includes("chief clerk") || r.includes("clerk-in-chief") || r.includes("clerk")) return 160;
  if (r.includes("daftri") || r.includes("daftari") || r.includes("water") || r.includes("sweeper") || r.includes("chowkidar")) return 130;
  return 175;
}

function isTeachingRole(roleStr) {
  const r = String(roleStr || "").toLowerCase();
  if (r.includes("principal")) return false;
  return r.includes("superintendent") || r.includes("supdt") || r.includes("assistant");
}

function normalizeCat2Role(roleStr) {
  const r = String(roleStr || "").trim();
  const low = r.toLowerCase();
  if (low.includes("center superintendent") || low.includes("centre superintendent") || low.includes("centre supdt")) return "Centre Supdt.";
  if (low.includes("deputy superintendent") || low.includes("dy. supdt")) return "Dy. Supdt";
  if (low.includes("assistant") || low.includes("asstt")) return "ASSISTANT";
  if (low.includes("clerk")) return "CENTRE CLERK";
  if (low.includes("daftri") || low.includes("daftari")) return "DAFTRI";
  if (low.includes("water")) return "WATER MAN";
  if (low.includes("chowkidar")) return "CHOWKIDAR";
  if (low.includes("sweeper")) return "SWEEPER";
  return r.toUpperCase();
}

function collectDutyRecordsFromSources(snaps, tUser) {
  const merged = new Map();

  const addRec = (rec) => {
    if (!rec || !rec.date || !rec.name) return;
    const key = `${rec.date}||${rec.shift}||${normName(rec.name)}`;
    if (!merged.has(key)) merged.set(key, rec);
  };

  snaps.forEach((snap) => {
    if (!snap?.exists()) return;
    const raw = snap.val() || {};
    if (!raw || typeof raw !== "object") return;

    Object.entries(raw).forEach(([fk, node]) => {
      if (!node || typeof node !== "object") return;
      if (!userMatches(node.username ?? node.Username ?? "", tUser)) return;
      const parts = String(fk).split("_");
      const dStr = normDateISO(node.date ?? node.Date ?? parts[0]);
      if (!dStr) return;
      const sh = normShift(node.shift ?? node.Shift ?? parts.slice(1).join("_") ?? "Morning");
      const sStr = Number(node.shiftStrength ?? node.ShiftStrength ?? 0) || 0;

      const assigns = node.assignments || node.dutyAssignments || {};
      if (assigns && typeof assigns === "object") {
        Object.entries(assigns).forEach(([staffKey, item]) => {
          const obj = typeof item === "object" && item !== null ? item : { room: String(item || "") };
          const cleanName = String(obj.name ?? obj.StaffName ?? staffKey ?? "").replace(/\s+/g, " ").trim();
          if (!cleanName) return;
          addRec({
            date: dStr,
            shift: sh,
            strength: sStr,
            name: cleanName,
            room: String(obj.room ?? obj.RoomAssigned ?? "").trim(),
            role: String(obj.role ?? obj.EffectiveRole ?? obj.baseDesig ?? "Assistant").trim(),
            baseDesig: String(obj.baseDesig ?? obj.BaseDesignation ?? obj.role ?? "Assistant").trim()
          });
        });
      }
    });
  });

  return [...merged.values()];
}

export async function loadBillingDatesAndStaff({ username, fromDate, toDate } = {}) {
  const code = await getMyCentreCode();
  const tUser = username || getMyUsername();
  const fStr = normDateISO(fromDate);
  const tStr = normDateISO(toDate);

  const [plansSnap, dutySnap, legacySnap, staffSnap] = await Promise.all([
    get(ref(rtdb, `centers/${code}/dutyPlans`)).catch(() => null),
    get(ref(rtdb, `centers/${code}/duty`)).catch(() => null),
    get(ref(rtdb, `centers/${code}/Duty_State_Store`)).catch(() => null),
    get(ref(rtdb, `centers/${code}/staff`)).catch(() => null)
  ]);

  const datesMap = new Map();
  const csMap = new Map();
  const clerkMap = new Map();
  const allStaffMap = new Map();

  const addUnique = (mp, name) => {
    const clean = String(name || "").trim();
    if (clean && !mp.has(clean.toLowerCase())) mp.set(clean.toLowerCase(), clean);
  };

  const recs = collectDutyRecordsFromSources([plansSnap, dutySnap, legacySnap], tUser);
  recs.forEach((rec) => {
    if (fStr && rec.date < fStr) return;
    if (tStr && rec.date > tStr) return;
    const cur = datesMap.get(rec.date) || { date: rec.date, isSunday: isSundayISO(rec.date), staffCount: 0 };
    cur.staffCount += 1;
    datesMap.set(rec.date, cur);

    addUnique(allStaffMap, rec.name);
    const eff = rec.role.toLowerCase();
    const base = rec.baseDesig.toLowerCase();
    if (eff.includes("centre supdt") || eff.includes("center superintendent") || base.includes("centre superintendent")) addUnique(csMap, rec.name);
    if (eff.includes("clerk") || base.includes("clerk")) addUnique(clerkMap, rec.name);
  });

  const staffRaw = staffSnap?.exists() ? Object.values(staffSnap.val() || {}) : [];
  staffRaw.forEach((s) => {
    if (!s || typeof s !== "object") return;
    if (!userMatches(s.username ?? s.Username ?? "", tUser)) return;
    const name = String(s.Name ?? s.name ?? "").trim();
    const desig = String(s.Designation ?? s.designation ?? "").toLowerCase();
    if (!name) return;
    addUnique(allStaffMap, name);
    if (desig.includes("centre supdt") || desig.includes("center superintendent")) addUnique(csMap, name);
    if (desig.includes("clerk")) addUnique(clerkMap, name);
  });

  const sortMap = (mp) => [...mp.values()].sort((a, b) => a.localeCompare(b));
  return {
    dates: [...datesMap.keys()].sort().map((k) => datesMap.get(k)),
    centreSupdts: sortMap(csMap),
    centreClerks: sortMap(clerkMap),
    allStaff: sortMap(allStaffMap)
  };
}

export async function generateAllCategoryBills(params) {
  const code = await getMyCentreCode();
  const tUser = params.username || getMyUsername();
  const fromDate = normDateISO(params.fromDate);
  const toDate = normDateISO(params.toDate);
  const teachDoubleSet = new Set((params.teachingDoubleDates || []).map(normDateISO));
  const nonTeachDoubleSet = new Set((params.nonTeachingDoubleDates || []).map(normDateISO));
  const includeOC = params.includeOpeningClosing !== false;
  const openingCsName = String(params.openingCsName || "__AUTO__").trim();
  const closingCsName = String(params.closingCsName || "__AUTO__").trim();
  const openingClerkName = String(params.openingClerkName || "__AUTO__").trim();
  const closingClerkName = String(params.closingClerkName || "__AUTO__").trim();

  const [plansSnap, dutySnap, legacySnap, staffSnap] = await Promise.all([
    get(ref(rtdb, `centers/${code}/dutyPlans`)).catch(() => null),
    get(ref(rtdb, `centers/${code}/duty`)).catch(() => null),
    get(ref(rtdb, `centers/${code}/Duty_State_Store`)).catch(() => null),
    get(ref(rtdb, `centers/${code}/staff`)).catch(() => null)
  ]);

  const principalNames = new Set();
  Object.values(staffSnap?.val() || {}).forEach((s) => {
    if (!s || typeof s !== "object") return;
    const n = normName(s.Name ?? s.name ?? "");
    const d = String(s.Designation ?? s.designation ?? s.Role ?? s.role ?? "").toLowerCase();
    if (n && d.includes("principal")) principalNames.add(n);
  });

  const allDates = new Set();
  const strengthMap = {};
  const records = collectDutyRecordsFromSources([plansSnap, dutySnap, legacySnap], tUser).filter((r) => {
    if (fromDate && r.date < fromDate) return false;
    if (toDate && r.date > toDate) return false;
    allDates.add(r.date);
    const dsKey = `${r.date}||${r.shift}`;
    if ((r.strength || 0) > (strengthMap[dsKey] || 0)) strengthMap[dsKey] = r.strength || 0;
    return true;
  });

  if (!records.length) {
    return { success: false, msg: "Chuni hui date range mein koi saved duty nahi mili." };
  }

  const sortedDates = [...allDates].sort();
  const cat1Map = {};
  const cat2Map = {};
  const cat3Map = {};
  const convClaimed = {};

  records.forEach((rec) => {
    const rLow = rec.role.toLowerCase();
    const isTD = teachDoubleSet.has(rec.date);
    const isNTD = nonTeachDoubleSet.has(rec.date);

    if (rLow.includes("supdt.-in-chief") || rLow.includes("chief superintendent")) {
      const isPrincipal =
        principalNames.has(normName(rec.name)) ||
        String(rec.name || "").toLowerCase().includes("principal") ||
        String(rec.role || "").toLowerCase().includes("principal") ||
        String(rec.baseDesig || "").toLowerCase().includes("principal");
      const cat1Double = isPrincipal ? isNTD : isTD;
      if (!cat1Map[rec.name]) cat1Map[rec.name] = { name: rec.name, role: "Supdt.-in-Chief", rate: 250, byDate: {} };
      if (!cat1Map[rec.name].byDate[rec.date]) cat1Map[rec.name].byDate[rec.date] = { morning: null, evening: null };
      cat1Map[rec.name].byDate[rec.date][rec.shift.toLowerCase()] = { isDouble: cat1Double };
    } else if (rLow.includes("chief clerk") || rLow.includes("clerk-in-chief")) {
      if (!cat3Map[rec.name]) cat3Map[rec.name] = { name: rec.name, role: "Clerk-in-Chief", rate: 160, byDate: {} };
      if (!cat3Map[rec.name].byDate[rec.date]) cat3Map[rec.name].byDate[rec.date] = { morning: null, evening: null };
      cat3Map[rec.name].byDate[rec.date][rec.shift.toLowerCase()] = { isDouble: isNTD };
    } else {
      const dispRole = normalizeCat2Role(rec.role);
      const rate = getStandardMduRate(dispRole);
      const teach = isTeachingRole(dispRole);
      const isDouble = teach ? isTD : isNTD;
      const key = `${rec.name.toLowerCase()}||${dispRole}`;
      if (!cat2Map[key]) {
        cat2Map[key] = { name: rec.name, role: dispRole, rate, isTeaching: teach, morningMarks: {}, eveningMarks: {}, conveyanceDays: {} };
      }
      if (rec.shift === "Morning") cat2Map[key].morningMarks[rec.date] = { present: true, isDouble };
      else cat2Map[key].eveningMarks[rec.date] = { present: true, isDouble };
      if (isDouble) {
        const pLow = rec.name.toLowerCase();
        convClaimed[pLow] = convClaimed[pLow] || {};
        if (!convClaimed[pLow][rec.date]) { convClaimed[pLow][rec.date] = true; cat2Map[key].conveyanceDays[rec.date] = true; }
      }
    }
  });

  const ensureCat2 = (personName, dispRole) => {
    if (!personName || personName === "__AUTO__" || personName === "__NONE__") return;
    const key = `${personName.toLowerCase()}||${dispRole}`;
    if (!cat2Map[key]) {
      cat2Map[key] = { name: personName, role: dispRole, rate: getStandardMduRate(dispRole), isTeaching: isTeachingRole(dispRole), morningMarks: {}, eveningMarks: {}, conveyanceDays: {} };
    }
  };
  if (includeOC) {
    ensureCat2(openingCsName, "Centre Supdt.");
    ensureCat2(closingCsName, "Centre Supdt.");
    ensureCat2(openingClerkName, "CENTRE CLERK");
    ensureCat2(closingClerkName, "CENTRE CLERK");
  }

  const buildCat13 = (mp) => Object.values(mp).map((obj) => {
    let single = 0, dbl = 0;
    const rows = [];
    sortedDates.forEach((dt) => {
      const e = obj.byDate[dt];
      if (!e || (!e.morning && !e.evening)) return;
      if (e.morning) { single++; if (e.morning.isDouble) dbl++; }
      if (e.evening) { single++; if (e.evening.isDouble) dbl++; }
      rows.push({ date: dt, morning: e.morning ? { present: true, isDouble: e.morning.isDouble } : null, evening: e.evening ? { present: true, isDouble: e.evening.isDouble } : null });
    });
    const totalDuties = single + dbl;
    const amount = totalDuties * obj.rate;
    return { name: obj.name, role: obj.role, rate: obj.rate, rows, singleDuties: single, doubleDuties: dbl, totalDuties, amount, amountWords: numberToIndianWords(amount) };
  });

  const roleOrder = { "Centre Supdt.": 1, "Dy. Supdt": 2, ASSISTANT: 3, "CENTRE CLERK": 4, DAFTRI: 5, "WATER MAN": 6, CHOWKIDAR: 7, SWEEPER: 8 };
  const cat2Entries = Object.values(cat2Map).sort((a, b) => (roleOrder[a.role] || 99) - (roleOrder[b.role] || 99) || a.name.localeCompare(b.name));

  let autoOC = false, autoCC = false, autoOK = false, autoCK = false;
  let cat2Total = 0;
  const cat2Rows = cat2Entries.map((item, i) => {
    let hasOpen = false, hasClose = false;
    const low = item.name.toLowerCase();
    if (includeOC) {
      if (item.role === "Centre Supdt.") {
        if (openingCsName === "__AUTO__" && !autoOC) { hasOpen = true; autoOC = true; }
        else if (openingCsName !== "__NONE__" && low === openingCsName.toLowerCase()) hasOpen = true;
        if (closingCsName === "__AUTO__" && !autoCC) { hasClose = true; autoCC = true; }
        else if (closingCsName !== "__NONE__" && low === closingCsName.toLowerCase()) hasClose = true;
      } else if (item.role === "CENTRE CLERK") {
        if (openingClerkName === "__AUTO__" && !autoOK) { hasOpen = true; autoOK = true; }
        else if (openingClerkName !== "__NONE__" && low === openingClerkName.toLowerCase()) hasOpen = true;
        if (closingClerkName === "__AUTO__" && !autoCK) { hasClose = true; autoCK = true; }
        else if (closingClerkName !== "__NONE__" && low === closingClerkName.toLowerCase()) hasClose = true;
      }
    }
    let mS = 0, mD = 0, eS = 0, eD = 0;
    sortedDates.forEach((dt) => {
      if (item.morningMarks[dt]?.present) { mS++; if (item.morningMarks[dt].isDouble) mD++; }
      if (item.eveningMarks[dt]?.present) { eS++; if (item.eveningMarks[dt].isDouble) eD++; }
    });
    if (hasOpen) eS++;
    if (hasClose) eS++;
    const mG = mS + mD, eG = eS + eD, totalDuties = mG + eG;
    const conv = Object.keys(item.conveyanceDays).length * 50;
    const netPayable = totalDuties * item.rate + conv;
    cat2Total += netPayable;
    return { srNo: i + 1, name: item.name, role: item.role, rate: item.rate, hasOpening: hasOpen, hasClosing: hasClose, morningMarks: item.morningMarks, eveningMarks: item.eveningMarks, mSingle: mS, mDouble: mD, mGrand: mG, eSingle: eS, eDouble: eD, eGrand: eG, totalDuties, localConveyance: conv, netPayable };
  });

  let seatingTotal = 0;
  const seatingRows = sortedDates.map((dt) => {
    const mStr = strengthMap[`${dt}||Morning`] || 0;
    const eStr = strengthMap[`${dt}||Evening`] || 0;
    const mAmt = mStr > 0 ? (mStr > 200 ? 50 : 30) : 0;
    const eAmt = eStr > 0 ? (eStr > 200 ? 50 : 30) : 0;
    const tot = mAmt + eAmt;
    seatingTotal += tot;
    return { date: dt, mStrength: mStr, eStrength: eStr, mAmount: mAmt, eAmount: eAmt, totalAmount: tot };
  });

  const dateShiftStrengths = {};
  sortedDates.forEach((dt) => {
    dateShiftStrengths[dt] = { morning: strengthMap[`${dt}||Morning`] || 0, evening: strengthMap[`${dt}||Evening`] || 0 };
  });

  return {
    success: true,
    fromDate,
    toDate,
    dates: sortedDates,
    dateShiftStrengths,
    category1: buildCat13(cat1Map),
    category2: { rows: cat2Rows, grandTotal: cat2Total, grandTotalWords: numberToIndianWords(cat2Total) },
    category3: buildCat13(cat3Map),
    seatingBill: { rows: seatingRows, grandTotal: seatingTotal, grandTotalWords: numberToIndianWords(seatingTotal) }
  };
}

export async function loadBeneficiarySummary(params) {
  const bill = await generateAllCategoryBills(params);
  if (!bill.success) return bill;
  const code = await getMyCentreCode();
  const tUser = params.username || getMyUsername();
  const staffSnap = await get(ref(rtdb, `centers/${code}/staff`)).catch(() => null);
  const benByName = {};
  Object.values(staffSnap?.val() || {}).forEach((s) => {
    if (!s || typeof s !== "object") return;
    if (!userMatches(s.username ?? s.Username ?? "", tUser)) return;
    const name = String(s.Name ?? s.name ?? "").trim();
    const ben = String(s["Beneficiary ID"] ?? s.beneficiaryId ?? "").trim().toUpperCase();
    if (name) benByName[name.toLowerCase()] = ben;
  });

  const rows = [];
  const idToNames = {};
  let grandTotal = 0;
  const addRow = (name, designation, amount) => {
    const ben = benByName[name.toLowerCase()] || "";
    rows.push({ name, designation, amount, beneficiaryId: ben });
    grandTotal += amount;
    if (ben) { idToNames[ben] = idToNames[ben] || new Set(); idToNames[ben].add(name); }
  };

  (bill.category1 || []).forEach((p) => addRow(p.name, "Supdt in Centre", p.amount));
  (bill.category2.rows || []).forEach((r) => addRow(r.name, r.role, r.netPayable));
  (bill.category3 || []).forEach((p) => addRow(p.name, "Clerk-in-Chief", p.amount));
  if (bill.seatingBill.grandTotal > 0) addRow(params.seatingTypist || "Seating Plan", "Seating Plan", bill.seatingBill.grandTotal);

  const sharedIdWarnings = Object.entries(idToNames)
    .filter(([, set]) => set.size > 1)
    .map(([beneficiaryId, set]) => ({ beneficiaryId, names: [...set] }));

  return { success: true, fromDate: bill.fromDate, toDate: bill.toDate, rows, grandTotal, sharedIdWarnings };
}
