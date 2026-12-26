import {
  subscribeCenterSection,
  getMyCentreCode
} from "./center-db.service.js";
import { normShift } from "./master-control.service.js";
import { normalizeDateISO } from "./seating.service.js";
import { listStaffMasterRecords } from "./duty.service.js";

function toList(obj = {}) {
  return Object.entries(obj || {}).map(([id, data]) => ({
    id,
    ...(typeof data === "object" && data !== null ? data : { value: data })
  }));
}

export function isSundayDateISO(isoDate) {
  const p = String(isoDate || "").split("-");
  if (p.length !== 3) return false;
  const dt = new Date(parseInt(p[0], 10), parseInt(p[1], 10) - 1, parseInt(p[2], 10));
  return dt.getDay() === 0;
}

export function numberToIndianWords(num) {
  let n = Math.round(Number(num) || 0);
  if (n === 0) return "ZERO ONLY";
  const ones = ["", "ONE", "TWO", "THREE", "FOUR", "FIVE", "SIX", "SEVEN", "EIGHT", "NINE", "TEN",
    "ELEVEN", "TWELVE", "THIRTEEN", "FOURTEEN", "FIFTEEN", "SIXTEEN", "SEVENTEEN", "EIGHTEEN", "NINETEEN"];
  const tens = ["", "", "TWENTY", "THIRTY", "FORTY", "FIFTY", "SIXTY", "SEVENTY", "EIGHTY", "NINETY"];
  const twoDigits = (x) => (x < 20 ? ones[x] : tens[Math.floor(x / 10)] + (x % 10 ? " " + ones[x % 10] : ""));
  const threeDigits = (x) => (x < 100 ? twoDigits(x) : ones[Math.floor(x / 100)] + " HUNDRED" + (x % 100 ? " " + twoDigits(x % 100) : ""));
  let str = "";
  const crore = Math.floor(n / 10000000); n %= 10000000;
  const lakh = Math.floor(n / 100000); n %= 100000;
  const thousand = Math.floor(n / 1000); n %= 1000;
  if (crore > 0) str += threeDigits(crore) + " CRORE ";
  if (lakh > 0) str += twoDigits(lakh) + " LAKH ";
  if (thousand > 0) str += twoDigits(thousand) + " THOUSAND ";
  if (n > 0) str += threeDigits(n);
  return str.trim() + " ONLY";
}

export function getStandardMduRate(roleStr) {
  const r = String(roleStr || "").toLowerCase().trim();
  if (r.includes("supdt.-in-chief") || r.includes("chief superintendent")) return 250;
  if (r.includes("center superintendent") || r.includes("centre superintendent") || r.includes("centre supdt")) return 250;
  if (r.includes("deputy superintendent") || r.includes("dy. supdt")) return 200;
  if (r.includes("assistant") || r.includes("asstt")) return 175;
  if (r.includes("chief clerk") || r.includes("clerk-in-chief")) return 160;
  if (r.includes("clerk")) return 160;
  if (r.includes("daftri") || r.includes("daftari") || r.includes("water") || r.includes("sweeper") || r.includes("chowkidar")) return 130;
  return 175;
}

export function isTeachingRoleForBill(roleStr) {
  const r = String(roleStr || "").toLowerCase();
  return r.includes("superintendent") || r.includes("supdt") || r.includes("assistant");
}

function normalizeCat2RoleLabel(roleStr) {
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

function collectAllDutyRecords(dutyRoot, legacyDutyState, fromISO, toISO) {
  const out = [];
  const seen = new Set();

  const pushRec = (raw, fallbackDate, fallbackShift) => {
    if (!raw || typeof raw !== "object") return;
    const dStr = normalizeDateISO(raw.date ?? raw.Date ?? raw["Exam Date"] ?? fallbackDate ?? "");
    if (!dStr) return;
    if (fromISO && dStr < fromISO) return;
    if (toISO && dStr > toISO) return;
    const sNorm = normShift(raw.shift ?? raw.Shift ?? fallbackShift ?? "Morning");
    const name = String(raw.staffName ?? raw.StaffName ?? raw.Name ?? raw.name ?? "").trim();
    if (!name) return;
    const role = String(raw.effectiveRole ?? raw.EffectiveRole ?? raw.role ?? raw.Role ?? raw.BaseDesignation ?? "Assistant").trim();
    const room = String(raw.room ?? raw.RoomAssigned ?? raw.RoomNo ?? "").trim();
    const seats = Number(raw.seats ?? raw.ShiftStrength ?? raw.Strength ?? 0) || 0;
    const key = `${dStr}|${sNorm}|${name.toLowerCase()}|${role.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ date: dStr, shift: sNorm, name, role, room, seats });
  };

  if (dutyRoot && typeof dutyRoot === "object") {
    Object.entries(dutyRoot).forEach(([fk, node]) => {
      if (!node || typeof node !== "object") return;
      const parts = String(fk).split("_");
      const fDate = parts[0] || "";
      const fShift = parts[1] || "Morning";
      Object.values(node).forEach((row) => pushRec(row, fDate, fShift));
    });
  }

  if (legacyDutyState && typeof legacyDutyState === "object") {
    Object.values(legacyDutyState).forEach((row) => pushRec(row, "", "Morning"));
  }

  return out;
}

export function computeBillingBundle({
  dutyRecords = [],
  staffMaster = [],
  fromDate = "",
  toDate = "",
  teachingDoubleDates = [],
  nonTeachingDoubleDates = [],
  includeOpeningClosing = true,
  openingCsName = "__AUTO__",
  closingCsName = "__AUTO__",
  openingClerkName = "__AUTO__",
  closingClerkName = "__AUTO__",
  seatingTypist = "Centre Clerk"
}) {
  const fISO = normalizeDateISO(fromDate);
  const tISO = normalizeDateISO(toDate);
  const teachDoubleSet = new Set(teachingDoubleDates.map(normalizeDateISO).filter(Boolean));
  const nonTeachDoubleSet = new Set(nonTeachingDoubleDates.map(normalizeDateISO).filter(Boolean));

  const benByName = {};
  (staffMaster || []).forEach((s) => {
    if (s?.name) benByName[s.name.toLowerCase()] = String(s.beneficiaryId || "").toUpperCase();
  });

  const allDatesSet = new Set();
  const shiftStrengthMap = {};
  const filtered = [];

  (dutyRecords || []).forEach((rec) => {
    const dStr = normalizeDateISO(rec.date);
    if (!dStr) return;
    if (fISO && dStr < fISO) return;
    if (tISO && dStr > tISO) return;
    allDatesSet.add(dStr);
    const dsKey = `${dStr}||${rec.shift}`;
    if ((rec.seats || 0) > (shiftStrengthMap[dsKey] || 0)) {
      shiftStrengthMap[dsKey] = rec.seats || 0;
    }
    filtered.push(rec);
  });

  const sortedDates = [...allDatesSet].sort();
  const cat1Map = {};
  const cat2Map = {};
  const cat3Map = {};
  const personConvClaimed = {};

  filtered.forEach((rec) => {
    const rLow = String(rec.role || "").toLowerCase();
    const isTeachDbl = teachDoubleSet.has(rec.date);
    const isNonTeachDbl = nonTeachDoubleSet.has(rec.date);

    if (rLow.includes("supdt.-in-chief") || rLow.includes("chief superintendent")) {
      if (!cat1Map[rec.name]) cat1Map[rec.name] = { name: rec.name, role: "Supdt.-in-Chief", rate: 250, byDate: {} };
      if (!cat1Map[rec.name].byDate[rec.date]) cat1Map[rec.name].byDate[rec.date] = { morning: null, evening: null };
      cat1Map[rec.name].byDate[rec.date][rec.shift.toLowerCase()] = { isDouble: isTeachDbl };
    } else if (rLow.includes("chief clerk") || rLow.includes("clerk-in-chief")) {
      if (!cat3Map[rec.name]) cat3Map[rec.name] = { name: rec.name, role: "Clerk-in-Chief", rate: 160, byDate: {} };
      if (!cat3Map[rec.name].byDate[rec.date]) cat3Map[rec.name].byDate[rec.date] = { morning: null, evening: null };
      cat3Map[rec.name].byDate[rec.date][rec.shift.toLowerCase()] = { isDouble: isNonTeachDbl };
    } else {
      const dispRole = normalizeCat2RoleLabel(rec.role);
      const rate = getStandardMduRate(dispRole);
      const teach = isTeachingRoleForBill(dispRole);
      const isDouble = teach ? isTeachDbl : isNonTeachDbl;
      const key = `${rec.name.toLowerCase()}||${dispRole}`;
      if (!cat2Map[key]) {
        cat2Map[key] = {
          name: rec.name, role: dispRole, rate, isTeaching: teach,
          morningMarks: {}, eveningMarks: {}, conveyanceDays: {}
        };
      }
      if (rec.shift === "Morning") cat2Map[key].morningMarks[rec.date] = { present: true, isDouble };
      else cat2Map[key].eveningMarks[rec.date] = { present: true, isDouble };

      if (isDouble) {
        const pLow = rec.name.toLowerCase();
        if (!personConvClaimed[pLow]) personConvClaimed[pLow] = new Set();
        if (!personConvClaimed[pLow].has(rec.date)) {
          personConvClaimed[pLow].add(rec.date);
          cat2Map[key].conveyanceDays[rec.date] = true;
        }
      }
    }
  });

  const ensureCat2 = (personName, dispRole) => {
    if (!personName || personName === "__AUTO__" || personName === "__NONE__") return;
    const key = `${personName.toLowerCase()}||${dispRole}`;
    if (!cat2Map[key]) {
      cat2Map[key] = {
        name: personName, role: dispRole, rate: getStandardMduRate(dispRole),
        isTeaching: isTeachingRoleForBill(dispRole), morningMarks: {}, eveningMarks: {}, conveyanceDays: {}
      };
    }
  };
  if (includeOpeningClosing) {
    ensureCat2(openingCsName, "Centre Supdt.");
    ensureCat2(closingCsName, "Centre Supdt.");
    ensureCat2(openingClerkName, "CENTRE CLERK");
    ensureCat2(closingClerkName, "CENTRE CLERK");
  }

  const buildSingleCat = (mapObj) => Object.values(mapObj).map((obj) => {
    let singleDuties = 0, doubleDuties = 0;
    const rows = [];
    sortedDates.forEach((dt) => {
      const entry = obj.byDate[dt];
      if (!entry || (!entry.morning && !entry.evening)) return;
      if (entry.morning) { singleDuties++; if (entry.morning.isDouble) doubleDuties++; }
      if (entry.evening) { singleDuties++; if (entry.evening.isDouble) doubleDuties++; }
      rows.push({ date: dt, morning: entry.morning, evening: entry.evening });
    });
    const totalDuties = singleDuties + doubleDuties;
    const amount = totalDuties * obj.rate;
    return { ...obj, rows, singleDuties, doubleDuties, totalDuties, amount, amountWords: numberToIndianWords(amount) };
  });

  const roleOrder = { "Centre Supdt.": 1, "Dy. Supdt": 2, "ASSISTANT": 3, "CENTRE CLERK": 4, "DAFTRI": 5, "WATER MAN": 6, "CHOWKIDAR": 7, "SWEEPER": 8 };
  const cat2Entries = Object.values(cat2Map).sort((a, b) => ((roleOrder[a.role] || 99) - (roleOrder[b.role] || 99)) || a.name.localeCompare(b.name));

  let autoOpenCs = false, autoCloseCs = false, autoOpenClk = false, autoCloseClk = false;
  let cat2GrandTotal = 0;
  const cat2Rows = cat2Entries.map((item, idx) => {
    let hasOpening = false, hasClosing = false;
    const low = item.name.toLowerCase();
    if (includeOpeningClosing) {
      if (item.role === "Centre Supdt.") {
        if (openingCsName === "__AUTO__") { if (!autoOpenCs) { hasOpening = true; autoOpenCs = true; } }
        else if (openingCsName !== "__NONE__" && low === openingCsName.toLowerCase()) hasOpening = true;
        if (closingCsName === "__AUTO__") { if (!autoCloseCs) { hasClosing = true; autoCloseCs = true; } }
        else if (closingCsName !== "__NONE__" && low === closingCsName.toLowerCase()) hasClosing = true;
      } else if (item.role === "CENTRE CLERK") {
        if (openingClerkName === "__AUTO__") { if (!autoOpenClk) { hasOpening = true; autoOpenClk = true; } }
        else if (openingClerkName !== "__NONE__" && low === openingClerkName.toLowerCase()) hasOpening = true;
        if (closingClerkName === "__AUTO__") { if (!autoCloseClk) { hasClosing = true; autoCloseClk = true; } }
        else if (closingClerkName !== "__NONE__" && low === closingClerkName.toLowerCase()) hasClosing = true;
      }
    }
    let mSingle = 0, mDouble = 0, eSingle = 0, eDouble = 0;
    sortedDates.forEach((dt) => {
      if (item.morningMarks[dt]?.present) { mSingle++; if (item.morningMarks[dt].isDouble) mDouble++; }
      if (item.eveningMarks[dt]?.present) { eSingle++; if (item.eveningMarks[dt].isDouble) eDouble++; }
    });
    if (hasOpening) eSingle++;
    if (hasClosing) eSingle++;
    const mGrand = mSingle + mDouble;
    const eGrand = eSingle + eDouble;
    const totalDuties = mGrand + eGrand;
    const localConveyance = Object.keys(item.conveyanceDays).length * 50;
    const netPayable = (totalDuties * item.rate) + localConveyance;
    cat2GrandTotal += netPayable;
    return {
      srNo: idx + 1, name: item.name, role: item.role, rate: item.rate,
      hasOpening, hasClosing, morningMarks: item.morningMarks, eveningMarks: item.eveningMarks,
      mSingle, mDouble, mGrand, eSingle, eDouble, eGrand, totalDuties, localConveyance, netPayable
    };
  });

  const seatingRows = [];
  let seatingGrandTotal = 0;
  const dateShiftStrengths = {};
  sortedDates.forEach((dt) => {
    const mStrength = shiftStrengthMap[`${dt}||Morning`] || 0;
    const eStrength = shiftStrengthMap[`${dt}||Evening`] || 0;
    const mAmount = mStrength > 0 ? (mStrength > 200 ? 50 : 30) : 0;
    const eAmount = eStrength > 0 ? (eStrength > 200 ? 50 : 30) : 0;
    const totalAmount = mAmount + eAmount;
    seatingGrandTotal += totalAmount;
    seatingRows.push({ date: dt, mStrength, eStrength, mAmount, eAmount, totalAmount });
    dateShiftStrengths[dt] = { morning: mStrength, evening: eStrength };
  });

  const cat1 = buildSingleCat(cat1Map);
  const cat3 = buildSingleCat(cat3Map);

  const benRows = [];
  let benTotal = 0;
  cat1.forEach((p) => { benRows.push({ name: p.name, designation: "Supdt in Centre", amount: p.amount, beneficiaryId: benByName[p.name.toLowerCase()] || "" }); benTotal += p.amount; });
  cat2Rows.forEach((r) => { benRows.push({ name: r.name, designation: r.role, amount: r.netPayable, beneficiaryId: benByName[r.name.toLowerCase()] || "" }); benTotal += r.netPayable; });
  cat3.forEach((p) => { benRows.push({ name: p.name, designation: "Clerk-in-Chief", amount: p.amount, beneficiaryId: benByName[p.name.toLowerCase()] || "" }); benTotal += p.amount; });
  if (seatingGrandTotal > 0) {
    benRows.push({ name: seatingTypist || "Centre Clerk", designation: "Seating Plan", amount: seatingGrandTotal, beneficiaryId: benByName[String(seatingTypist || "").toLowerCase()] || "" });
    benTotal += seatingGrandTotal;
  }

  return {
    fromDate: fISO, toDate: tISO, dates: sortedDates, dateShiftStrengths,
    category1: cat1,
    category2: { rows: cat2Rows, grandTotal: cat2GrandTotal, grandTotalWords: numberToIndianWords(cat2GrandTotal) },
    category3: cat3,
    seatingBill: { rows: seatingRows, grandTotal: seatingGrandTotal, grandTotalWords: numberToIndianWords(seatingGrandTotal) },
    beneficiarySummary: { rows: benRows, grandTotal: benTotal }
  };
}

export function subscribeBillingDataSource(callback) {
  let dutyRoot = null, legacyDutyState = null, rawStaff = null;
  const emit = () => {
    const staffMaster = listStaffMasterRecords(rawStaff);
    const dutyRecords = collectAllDutyRecords(dutyRoot, legacyDutyState, "", "");
    callback({ dutyRecords, staffMaster });
  };
  const u1 = subscribeCenterSection("dutyAssignments", (raw) => { dutyRoot = raw || null; emit(); });
  const u2 = subscribeCenterSection("Duty_State_Store", (raw) => { legacyDutyState = raw || null; emit(); });
  const u3 = subscribeCenterSection("staff", (raw) => { rawStaff = raw || null; emit(); });
  return () => { u1?.(); u2?.(); u3?.(); };
}
