import { rtdb } from "../config/firebase-config.js";
import { ref, remove, set } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import {
  getMyCentreCode,
  readCenterSection,
  subscribeCenterSection
} from "./center-db.service.js";
import { frameKey, normShift, normalizeQpid } from "./master-control.service.js";
import { normalizeDateISO } from "./seating.service.js";

function toList(obj = {}) {
  return Object.entries(obj || {}).map(([id, data]) => ({
    id,
    ...(typeof data === "object" && data !== null ? data : { value: data })
  }));
}

function normRoomKey(r) {
  return String(r ?? "").trim().toLowerCase();
}

export function buildSeatingRoomSummary(seatingPayload) {
  const records = Array.isArray(seatingPayload?.records)
    ? seatingPayload.records
    : Object.values(seatingPayload?.records || {});

  const byRoom = {};
  records.forEach((rec) => {
    if (!rec || typeof rec !== "object") return;
    const room = String(rec.room ?? rec.RoomNo ?? rec["Room No"] ?? "").trim();
    const roll = String(rec.roll ?? rec.RollNumber ?? rec["Roll No"] ?? "").trim();
    const code = normalizeQpid(rec.code ?? rec.PaperCode ?? rec["Paper Code"] ?? "");
    if (!room || !roll) return;

    const key = normRoomKey(room);
    if (!byRoom[key]) {
      byRoom[key] = {
        room,
        rolls: [],
        codes: new Set(),
        courses: new Set(),
        count: 0
      };
    }
    byRoom[key].rolls.push(roll);
    byRoom[key].count += 1;
    if (code) byRoom[key].codes.add(code);
    if (rec.course) byRoom[key].courses.add(String(rec.course).trim());
  });

  const out = {};
  Object.values(byRoom).forEach((entry) => {
    const sortedRolls = [...entry.rolls].sort((a, b) =>
      a.localeCompare(b, undefined, { numeric: true })
    );
    const firstRoll = sortedRolls[0] || "";
    const lastRoll = sortedRolls[sortedRolls.length - 1] || "";
    const rollRange = firstRoll
      ? firstRoll === lastRoll
        ? firstRoll
        : `${firstRoll} - ${lastRoll}`
      : "";
    out[normRoomKey(entry.room)] = {
      room: entry.room,
      seats: entry.count,
      rollRange,
      codes: [...entry.codes],
      courses: [...entry.courses]
    };
  });
  return out;
}

function normalizeDutyRecord(id, raw, fallbackDate, fallbackShift) {
  const room = String(raw?.room ?? raw?.RoomNo ?? raw?.["Room No"] ?? "").trim();
  const role = String(raw?.role ?? raw?.Role ?? raw?.Designation ?? raw?.designation ?? "Invigilator").trim();
  const staffName = String(raw?.staffName ?? raw?.StaffName ?? raw?.Name ?? raw?.name ?? "").trim();
  const beneficiaryId = String(
    raw?.beneficiaryId ?? raw?.BeneficiaryID ?? raw?.["Beneficiary ID"] ?? ""
  )
    .trim()
    .toUpperCase();
  const rollRange = String(raw?.rollRange ?? raw?.RollRange ?? raw?.["Roll Range"] ?? "").trim();
  const seats = Number(raw?.seats ?? raw?.Seats ?? raw?.Strength ?? 0) || 0;
  const codes = Array.isArray(raw?.codes)
    ? raw.codes.map(normalizeQpid).filter(Boolean)
    : String(raw?.codes ?? raw?.QPIDs ?? "")
        .split(/[\s,]+/)
        .map(normalizeQpid)
        .filter(Boolean);

  return {
    id: String(id || `${role}_${room || "center"}_${staffName}`).replace(/[.#$/\[\]]/g, "_"),
    date: normalizeDateISO(raw?.date ?? fallbackDate),
    shift: normShift(raw?.shift ?? fallbackShift),
    room,
    role,
    staffName,
    beneficiaryId,
    rollRange,
    seats,
    codes,
    updatedAt: String(raw?.updatedAt || "")
  };
}

export function subscribeDutyShift(date, shift, callback) {
  const iso = normalizeDateISO(date);
  const shiftNorm = normShift(shift);
  const fk = frameKey(iso, shiftNorm);

  let primaryData = null;
  let legacyData = null;

  const emit = () => {
    const map = new Map();

    // Legacy Staff_Duty_Store fallback (if present in RTDB)
    if (legacyData && typeof legacyData === "object") {
      Object.entries(legacyData).forEach(([k, row]) => {
        if (!row || typeof row !== "object") return;
        const rDate = normalizeDateISO(row.Date ?? row["Exam Date"] ?? row.date ?? "");
        const rShift = normShift(row.Shift ?? row.shift ?? "Morning");
        if (rDate !== iso || rShift !== shiftNorm) return;
        const rec = normalizeDutyRecord(k, row, iso, shiftNorm);
        if (rec.staffName || rec.room) map.set(`${rec.role}__${normRoomKey(rec.room)}__${rec.id}`, rec);
      });
    }

    // Primary dutyAssignments/{date}_{shift}
    if (primaryData && typeof primaryData === "object") {
      const entries = primaryData.entries && typeof primaryData.entries === "object"
        ? primaryData.entries
        : primaryData;
      Object.entries(entries).forEach(([k, row]) => {
        if (k === "username" || k === "date" || k === "shift" || k === "updatedAt") return;
        if (!row || typeof row !== "object") return;
        const rec = normalizeDutyRecord(k, row, iso, shiftNorm);
        if (rec.staffName || rec.room || rec.role) {
          map.set(`${rec.role}__${normRoomKey(rec.room)}`, rec);
        }
      });
    }

    const list = [...map.values()].sort((a, b) =>
      String(a.room || "").localeCompare(String(b.room || ""), undefined, { numeric: true }) ||
      String(a.role || "").localeCompare(String(b.role || ""))
    );
    callback({ records: list, hasSaved: list.length > 0 });
  };

  const unsubPrimary = subscribeCenterSection(`dutyAssignments/${fk}`, (raw) => {
    primaryData = raw || null;
    emit();
  });

  const unsubLegacy = subscribeCenterSection("Staff_Duty_Store", (raw) => {
    legacyData = raw || null;
    emit();
  });

  return () => {
    unsubPrimary?.();
    unsubLegacy?.();
  };
}

export async function saveDutyAssignment(date, shift, record, username = "") {
  const centreCode = await getMyCentreCode();
  const iso = normalizeDateISO(date);
  const shiftNorm = normShift(shift);
  const fk = frameKey(iso, shiftNorm);

  const staffName = String(record?.staffName || "").trim();
  const role = String(record?.role || "Invigilator").trim();
  const room = String(record?.room || "").trim();
  if (!staffName) throw new Error("Staff Member select karein.");

  const safeKey = String(record?.id || `${role}_${room || "center"}_${staffName}`)
    .replace(/[^A-Za-z0-9_-]/g, "_")
    .slice(0, 80);

  const clean = {
    username,
    date: iso,
    shift: shiftNorm,
    room,
    role,
    staffName,
    beneficiaryId: String(record?.beneficiaryId || "").trim().toUpperCase(),
    rollRange: String(record?.rollRange || "").trim(),
    seats: Number(record?.seats || 0) || 0,
    codes: Array.isArray(record?.codes) ? record.codes.map(normalizeQpid).filter(Boolean) : [],
    updatedAt: new Date().toISOString()
  };

  await set(ref(rtdb, `centers/${centreCode}/dutyAssignments/${fk}/${safeKey}`), clean);
  return clean;
}

export async function deleteDutyAssignment(date, shift, id) {
  const centreCode = await getMyCentreCode();
  const iso = normalizeDateISO(date);
  const fk = frameKey(iso, shift);
  const safeKey = String(id || "").replace(/[^A-Za-z0-9_-]/g, "_");
  await remove(ref(rtdb, `centers/${centreCode}/dutyAssignments/${fk}/${safeKey}`));
}

export async function clearDutyShift(date, shift) {
  const centreCode = await getMyCentreCode();
  const iso = normalizeDateISO(date);
  const fk = frameKey(iso, shift);
  await remove(ref(rtdb, `centers/${centreCode}/dutyAssignments/${fk}`));
}

export function listStaffMasterRecords(rawStaffObj) {
  return toList(rawStaffObj || {}).map((s) => ({
    id: s.id,
    name: String(s.Name ?? s.name ?? "").trim(),
    designation: String(s.Designation ?? s.designation ?? "").trim(),
    beneficiaryId: String(s["Beneficiary ID"] ?? s.beneficiaryId ?? "").trim().toUpperCase()
  }));
}
