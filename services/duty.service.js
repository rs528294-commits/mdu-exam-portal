import { rtdb } from "../config/firebase-config.js";
import { ref, remove, set } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import {
  getMyCentreCode,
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

function normUser(u) {
  return String(u ?? "").trim().toLowerCase();
}

function toTruthyLock(v) {
  if (v === true || v === 1) return true;
  if (!v) return false;
  const s = String(v).trim().toLowerCase();
  return s === "true" || s === "1" || s === "yes" || s === "y" || s === "locked";
}

export function normRoomKey(r) {
  return String(r ?? "")
    .trim()
    .toLowerCase()
    .replace(/^room[\s_-]*/i, "")
    .trim();
}

export function dateKeyVariants(date) {
  const iso = normalizeDateISO(date);
  if (!iso) return [];
  const [y, m, d] = iso.split("-");
  return [...new Set([iso, `${d}-${m}-${y}`, `${d}/${m}/${y}`])];
}

export function shiftKeyVariants(shift) {
  const norm = normShift(shift);
  return [...new Set([norm, norm.toLowerCase(), norm.toUpperCase()])];
}

export function frameKeyVariants(date, shift) {
  const out = new Set();
  for (const dk of dateKeyVariants(date)) {
    for (const sk of shiftKeyVariants(shift)) {
      out.add(`${dk}_${sk}`);
    }
  }
  return [...out];
}

function extractSeatingRecords(payload) {
  if (!payload || typeof payload !== "object") return [];
  if (Array.isArray(payload.records)) return payload.records;
  if (payload.records && typeof payload.records === "object") {
    return Object.values(payload.records);
  }
  const out = [];
  Object.entries(payload).forEach(([k, v]) => {
    if (["username", "date", "shift", "updatedAt", "roomCopiesMap"].includes(k)) return;
    if (Array.isArray(v)) out.push(...v);
    else if (v && typeof v === "object" && (v.roll || v.RollNo || v.RollNumber || v.room || v.RoomNo)) out.push(v);
  });
  return out;
}

export function buildSeatingRoomSummary(seatingPayload) {
  const records = extractSeatingRecords(seatingPayload);
  const byRoom = {};

  records.forEach((rec) => {
    if (!rec || typeof rec !== "object") return;
    const room = String(
      rec.room ?? rec.RoomNo ?? rec["Room No"] ?? rec.roomName ?? rec.RoomAssigned ?? ""
    ).trim();
    const roll = String(
      rec.roll ?? rec.RollNumber ?? rec.RollNo ?? rec["Roll No"] ?? rec.Roll ?? ""
    ).trim();
    const code = normalizeQpid(rec.code ?? rec.PaperCode ?? rec["Paper Code"] ?? "");
    if (!room) return;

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
    if (roll) byRoom[key].rolls.push(roll);
    byRoom[key].count += 1;
    if (code) byRoom[key].codes.add(code);
    if (rec.course) byRoom[key].courses.add(String(rec.course).trim());
  });

  const byRoomMap = {};
  let totalCandidates = 0;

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

    totalCandidates += entry.count;
    byRoomMap[normRoomKey(entry.room)] = {
      room: entry.room,
      seats: entry.count,
      rollRange,
      codes: [...entry.codes],
      courses: [...entry.courses]
    };
  });

  return { byRoom: byRoomMap, totalCandidates };
}

function collectLegacySeatingRows(legacyStore, iso, shiftNorm) {
  if (!legacyStore || typeof legacyStore !== "object") return [];
  const rows = [];
  Object.values(legacyStore).forEach((row) => {
    if (!row || typeof row !== "object") return;
    const rDate = normalizeDateISO(row.Date ?? row["Exam Date"] ?? row.date ?? "");
    const rShift = normShift(row.Shift ?? row.shift ?? "Morning");
    if (iso && rDate && rDate !== iso) return;
    if (shiftNorm && rShift && rShift !== shiftNorm) return;
    rows.push({
      room: row.RoomNo ?? row["Room No"] ?? row.room ?? "",
      roll: row.RollNumber ?? row.RollNo ?? row.roll ?? "",
      code: row.PaperCode ?? row["Paper Code"] ?? row.code ?? "",
      course: row.Course ?? row.course ?? ""
    });
  });
  return rows;
}

export function subscribeSeatingSummaryForFrame(date, shift, callback) {
  const iso = normalizeDateISO(date);
  const shiftNorm = normShift(shift);
  const variants = frameKeyVariants(iso, shiftNorm);
  let rootPlans = null;
  let legacySeatingStore = null;

  const emit = () => {
    let bestPayload = null;
    if (rootPlans && typeof rootPlans === "object") {
      for (const vk of variants) {
        if (rootPlans[vk]) {
          bestPayload = rootPlans[vk];
          break;
        }
      }
      if (!bestPayload) {
        const target = frameKey(iso, shiftNorm).toLowerCase();
        for (const [k, v] of Object.entries(rootPlans)) {
          if (String(k).toLowerCase() === target) {
            bestPayload = v;
            break;
          }
        }
      }
    }

    const primarySummary = buildSeatingRoomSummary(bestPayload);
    if (primarySummary.totalCandidates > 0) {
      callback(primarySummary);
      return;
    }

    const legacyRows = collectLegacySeatingRows(legacySeatingStore, iso, shiftNorm);
    callback(buildSeatingRoomSummary({ records: legacyRows }));
  };

  const unsubPlans = subscribeCenterSection("seatingPlans", (raw) => {
    rootPlans = raw || null;
    emit();
  });

  const unsubLegacy = subscribeCenterSection("Seating_State_Store", (raw) => {
    legacySeatingStore = raw || null;
    emit();
  });

  return () => {
    unsubPlans?.();
    unsubLegacy?.();
  };
}

function normalizeDutyRecord(id, raw, fallbackDate, fallbackShift) {
  const room = String(
    raw?.RoomAssigned ??
      raw?.room ??
      raw?.RoomNo ??
      raw?.["Room No"] ??
      raw?.roomName ??
      raw?.DutyArea ??
      ""
  ).trim();
  const role = String(
    raw?.EffectiveRole ??
      raw?.role ??
      raw?.Role ??
      raw?.effectiveRole ??
      raw?.BaseDesignation ??
      raw?.Designation ??
      raw?.designation ??
      "Assistant"
  ).trim();
  const staffName = String(
    raw?.StaffName ?? raw?.staffName ?? raw?.Name ?? raw?.name ?? ""
  ).trim();
  const beneficiaryId = String(
    raw?.beneficiaryId ?? raw?.BeneficiaryID ?? raw?.["Beneficiary ID"] ?? raw?.benId ?? ""
  )
    .trim()
    .toUpperCase();
  const rollRange = String(raw?.rollRange ?? raw?.RollRange ?? raw?.["Roll Range"] ?? "").trim();
  const seats =
    Number(
      raw?.ShiftStrength ??
        raw?.seats ??
        raw?.Seats ??
        raw?.Strength ??
        raw?.allotted ??
        raw?.candidates ??
        0
    ) || 0;
  const codes = Array.isArray(raw?.codes)
    ? raw.codes.map(normalizeQpid).filter(Boolean)
    : String(raw?.codes ?? raw?.QPIDs ?? "")
        .split(/[\s,]+/)
        .map(normalizeQpid)
        .filter(Boolean);

  return {
    id: String(id || `${role}_${room || "center"}_${staffName}`).replace(/[.#$/\[\]]/g, "_"),
    username: String(raw?.Username ?? raw?.username ?? "").trim(),
    date: normalizeDateISO(raw?.date ?? raw?.["Exam Date"] ?? raw?.Date ?? fallbackDate),
    shift: normShift(raw?.shift ?? raw?.Shift ?? fallbackShift),
    room,
    role,
    staffName,
    beneficiaryId,
    rollRange,
    seats,
    codes,
    updatedAt: String(raw?.updatedAt ?? raw?.UpdatedAt ?? "")
  };
}

function collectFromNode(node, map, iso, shiftNorm, allowUnmatchedFrame = false) {
  if (!node || typeof node !== "object") return;
  const entries =
    node.entries && typeof node.entries === "object"
      ? node.entries
      : Array.isArray(node.records)
        ? Object.fromEntries(node.records.map((r, i) => [`rec_${i}`, r]))
        : node;

  Object.entries(entries).forEach(([k, row]) => {
    if (["username", "date", "shift", "updatedAt", "records"].includes(k)) return;
    if (!row || typeof row !== "object") return;

    const rawDate = row.date ?? row["Exam Date"] ?? row.Date;
    const rawShift = row.shift ?? row.Shift;
    const rDate = rawDate ? normalizeDateISO(rawDate) : iso;
    const rShift = rawShift ? normShift(rawShift) : shiftNorm;

    if (!allowUnmatchedFrame) {
      if (iso && rDate && rDate !== iso) return;
      if (shiftNorm && rShift && rShift !== shiftNorm) return;
    }

    const rec = normalizeDutyRecord(k, row, iso, shiftNorm);
    if (!rec.staffName && !rec.room) return;
    const dedupKey = `${rec.staffName.toLowerCase() || rec.id}__${rec.role.toLowerCase()}`;
    map.set(dedupKey, rec);
  });
}

export function subscribeDutyShift(date, shift, callback) {
  const iso = normalizeDateISO(date);
  const shiftNorm = normShift(shift);
  const variants = new Set(frameKeyVariants(iso, shiftNorm).map((x) => x.toLowerCase()));

  let dutyStateStore = null;
  let staffDutyStore = null;
  let dutyRosterStore = null;
  let allDutyRootData = null;

  const emit = () => {
    const map = new Map();

    collectFromNode(dutyStateStore, map, iso, shiftNorm, false);
    collectFromNode(staffDutyStore, map, iso, shiftNorm, false);
    collectFromNode(dutyRosterStore, map, iso, shiftNorm, false);

    if (allDutyRootData && typeof allDutyRootData === "object") {
      Object.entries(allDutyRootData).forEach(([k, node]) => {
        if (variants.has(String(k).toLowerCase())) {
          collectFromNode(node, map, iso, shiftNorm, true);
        }
      });
    }

    const list = [...map.values()].sort(
      (a, b) =>
        String(a.room || "").localeCompare(String(b.room || ""), undefined, { numeric: true }) ||
        String(a.role || "").localeCompare(String(b.role || "")) ||
        String(a.staffName || "").localeCompare(String(b.staffName || ""))
    );
    callback({ records: list, hasSaved: list.length > 0 });
  };

  const unsubDutyState = subscribeCenterSection("Duty_State_Store", (raw) => {
    dutyStateStore = raw || null;
    emit();
  });

  const unsubLegacy1 = subscribeCenterSection("Staff_Duty_Store", (raw) => {
    staffDutyStore = raw || null;
    emit();
  });

  const unsubLegacy2 = subscribeCenterSection("Duty_Roster_Store", (raw) => {
    dutyRosterStore = raw || null;
    emit();
  });

  const unsubRoot = subscribeCenterSection("dutyAssignments", (raw) => {
    allDutyRootData = raw || null;
    emit();
  });

  return () => {
    unsubDutyState?.();
    unsubLegacy1?.();
    unsubLegacy2?.();
    unsubRoot?.();
  };
}

export function subscribeDutyLockState(date, shift, callback) {
  const iso = normalizeDateISO(date);
  const shiftNorm = normShift(shift);
  const variants = new Set(frameKeyVariants(iso, shiftNorm).map((x) => x.toLowerCase()));

  let primaryLocks = null;
  let legacyLockRows = null;

  const checkFlag = (entry) => {
    if (entry === true || entry === 1) return true;
    if (!entry || typeof entry !== "object") return false;
    const v = entry.locked ?? entry.isLocked ?? entry.IsLocked;
    return toTruthyLock(v);
  };

  const emit = () => {
    let locked = false;

    if (primaryLocks && typeof primaryLocks === "object") {
      Object.entries(primaryLocks).forEach(([k, val]) => {
        if (!variants.has(String(k).toLowerCase())) return;
        if (checkFlag(val) || checkFlag(val?.duty)) locked = true;
      });
    }

    if (!locked && legacyLockRows && typeof legacyLockRows === "object") {
      Object.values(legacyLockRows).forEach((row) => {
        if (!row || typeof row !== "object") return;
        const rDate = normalizeDateISO(row.Date ?? row["Exam Date"] ?? row.date ?? "");
        const rShift = normShift(row.Shift ?? row.shift ?? "Morning");
        const mod = String(row.ModuleKey ?? row.moduleKey ?? "").trim().toLowerCase();
        if (rDate === iso && rShift === shiftNorm && mod === "duty" && toTruthyLock(row.IsLocked ?? row.locked)) {
          locked = true;
        }
      });
    }

    callback(locked);
  };

  const unsubPrimary = subscribeCenterSection("locks", (raw) => {
    primaryLocks = raw || null;
    emit();
  });

  const unsubLegacy = subscribeCenterSection("Locks_Master", (raw) => {
    legacyLockRows = raw || null;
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
  const role = String(record?.role || "Assistant").trim();
  const room = String(record?.room || "").trim();
  if (!staffName) throw new Error("Staff Member select karein.");

  const safeKey = String(record?.id || `${role}_${room || "center"}_${staffName}`)
    .replace(/[^A-Za-z0-9_-]/g, "_")
    .slice(0, 80);

  const clean = {
    username: normUser(username) || username,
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
  const variants = frameKeyVariants(iso, shift);
  for (const vk of variants) {
    await remove(ref(rtdb, `centers/${centreCode}/dutyAssignments/${vk}`));
  }
}

export function listStaffMasterRecords(rawStaffObj) {
  return toList(rawStaffObj || {}).map((s) => ({
    id: s.id,
    name: String(s.Name ?? s.name ?? "").trim(),
    designation: String(s.Designation ?? s.designation ?? "").trim(),
    beneficiaryId: String(s["Beneficiary ID"] ?? s.beneficiaryId ?? "").trim().toUpperCase()
  }));
}

export async function importLegacyDutyAndLocksFromWorkbook(workbook, username = "") {
  const centreCode = await getMyCentreCode();
  const targetUser = normUser(username);
  const sheetToRows = (name) =>
    workbook?.Sheets?.[name] ? window.XLSX.utils.sheet_to_json(workbook.Sheets[name]) : [];

  const sameUser = (row) => {
    const ru = normUser(row?.Username ?? row?.username);
    return !targetUser || !ru || ru === targetUser;
  };

  const dutyRows = sheetToRows("Duty_State_Store").filter(sameUser);
  const seatingRows = sheetToRows("Seating_State_Store").filter(sameUser);
  const lockRows = sheetToRows("Locks_Master").filter(sameUser);

  const seatingByFrame = new Map();
  for (const r of seatingRows) {
    const iso = normalizeDateISO(r.Date ?? r["Exam Date"] ?? r.date ?? "");
    const shiftNorm = normShift(r.Shift ?? r.shift ?? "Morning");
    if (!iso) continue;
    const fk = frameKey(iso, shiftNorm);
    if (!seatingByFrame.has(fk)) seatingByFrame.set(fk, []);
    seatingByFrame.get(fk).push({
      room: r.RoomNo ?? r["Room No"] ?? r.room ?? "",
      roll: r.RollNumber ?? r.RollNo ?? r.roll ?? "",
      code: r.PaperCode ?? r["Paper Code"] ?? r.code ?? ""
    });
  }

  const roomMetaByFrame = new Map();
  for (const [fk, recs] of seatingByFrame.entries()) {
    roomMetaByFrame.set(fk, buildSeatingRoomSummary({ records: recs }).byRoom);
  }

  let dutyImported = 0;
  for (const r of dutyRows) {
    const iso = normalizeDateISO(r.Date ?? r["Exam Date"] ?? r.date ?? "");
    const shiftNorm = normShift(r.Shift ?? r.shift ?? "Morning");
    const staffName = String(r.StaffName ?? r.staffName ?? r.Name ?? "").trim();
    if (!iso || !staffName) continue;

    const fk = frameKey(iso, shiftNorm);
    const room = String(r.RoomAssigned ?? r.room ?? r.RoomNo ?? "").trim();
    const role = String(r.EffectiveRole ?? r.role ?? r.BaseDesignation ?? "Assistant").trim();
    const roomMeta = roomMetaByFrame.get(fk)?.[normRoomKey(room)] || null;

    const safeKey = `imp_${role}_${room || "center"}_${staffName}`
      .replace(/[^A-Za-z0-9_-]/g, "_")
      .slice(0, 80);

    await set(ref(rtdb, `centers/${centreCode}/dutyAssignments/${fk}/${safeKey}`), {
      username: normUser(username) || username,
      date: iso,
      shift: shiftNorm,
      room: roomMeta?.room || room,
      role,
      staffName,
      beneficiaryId: String(r.BeneficiaryID ?? r.beneficiaryId ?? "").trim().toUpperCase(),
      rollRange: roomMeta?.rollRange || "",
      seats: roomMeta?.seats ?? (Number(r.ShiftStrength ?? r.seats ?? 0) || 0),
      codes: roomMeta?.codes || [],
      updatedAt: new Date().toISOString()
    });
    dutyImported++;
  }

  let locksImported = 0;
  for (const r of lockRows) {
    const iso = normalizeDateISO(r.Date ?? r["Exam Date"] ?? r.date ?? "");
    const shiftNorm = normShift(r.Shift ?? r.shift ?? "Morning");
    const modKey = String(r.ModuleKey ?? r.moduleKey ?? "").trim().toLowerCase();
    if (!iso || modKey !== "duty") continue;

    const fk = frameKey(iso, shiftNorm);
    await set(ref(rtdb, `centers/${centreCode}/locks/${fk}/duty`), {
      locked: toTruthyLock(r.IsLocked ?? r.locked),
      updatedBy: username,
      updatedAt: new Date().toISOString()
    });
    locksImported++;
  }

  return { dutyImported, locksImported, framesWithSeating: seatingByFrame.size };
}
