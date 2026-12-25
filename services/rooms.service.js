import {
  readCenterSection,
  saveCenterRecord,
  subscribeCenterSection
} from "./center-db.service.js";
import { rtdb } from "../config/firebase-config.js";
import { ref, remove } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { getMyCentreCode } from "./center-db.service.js";

export function normalizeRows(rawRows) {
  if (Array.isArray(rawRows)) {
    return rawRows.map((n) => Math.max(0, Number(n) || 0));
  }
  if (typeof rawRows === "string") {
    const trimmed = rawRows.trim();
    if (!trimmed) return [];
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.map((n) => Math.max(0, Number(n) || 0));
      }
    } catch (_) {
      return trimmed
        .split(/[,\s]+/)
        .map((x) => Number(x.replace(/[\[\]]/g, "")))
        .filter((n) => !Number.isNaN(n) && n >= 0);
    }
  }
  return [];
}

export function rowsCapacity(rows) {
  return normalizeRows(rows).reduce((sum, n) => sum + n, 0);
}

export function shiftKey(date, shift) {
  const d = String(date || "").trim();
  const s = String(shift || "morning").trim().toLowerCase();
  return `${d}_${s}`;
}

function normalizeRoom(key, raw = {}) {
  const roomName = String(raw["Room Name"] ?? raw.roomName ?? raw.name ?? "").trim();
  const rows = normalizeRows(raw.Row ?? raw.rows ?? []);
  const capacity = Number(raw.Capacity ?? raw.capacity ?? rowsCapacity(rows)) || 0;

  return {
    id: key,
    roomName,
    capacity,
    rows,
    username: raw.Username ?? raw.username ?? ""
  };
}

export function subscribeRoomsMaster(callback) {
  return subscribeCenterSection("rooms", (data) => {
    const list = Object.entries(data || {})
      .map(([key, val]) => normalizeRoom(key, val))
      .sort((a, b) => a.roomName.localeCompare(b.roomName, undefined, { numeric: true }));
    callback(list);
  });
}

export function subscribeShiftRoomOverrides(date, shift, callback) {
  const key = shiftKey(date, shift);
  return subscribeCenterSection(`roomOverrides/${key}`, (data) => {
    callback(data || {});
  });
}

export async function getEffectiveRoomsForShift(date, shift) {
  const [roomsRaw, overridesRaw] = await Promise.all([
    readCenterSection("rooms"),
    readCenterSection(`roomOverrides/${shiftKey(date, shift)}`)
  ]);
  const overrides = overridesRaw || {};
  return Object.entries(roomsRaw || {})
    .map(([id, raw]) => {
      const base = normalizeRoom(id, raw);
      const ov = overrides[id];
      if (!ov) return { ...base, isOverride: false };
      const rows = normalizeRows(ov.Row ?? ov.rows ?? base.rows);
      const capacity = Number(ov.Capacity ?? ov.capacity ?? rowsCapacity(rows)) || base.capacity;
      return {
        ...base,
        capacity,
        rows,
        isOverride: true,
        updatedAt: ov.updatedAt || ""
      };
    })
    .sort((a, b) => a.roomName.localeCompare(b.roomName, undefined, { numeric: true }));
}

export async function saveMasterRoom({ id = "", roomName, capacity, rows, username = "" }) {
  const cleanName = String(roomName || "").trim();
  if (!cleanName) throw new Error("Room Name required");

  const parsedRows = normalizeRows(rows);
  const finalCap = Number(capacity) > 0 ? Number(capacity) : rowsCapacity(parsedRows);
  const safeKey =
    id || `room_${cleanName.toLowerCase().replace(/[^a-z0-9]+/g, "_")}_${Date.now()}`;

  await saveCenterRecord("rooms", safeKey, {
    Username: username,
    "Room Name": cleanName,
    Capacity: finalCap,
    Row: JSON.stringify(parsedRows)
  });
  return safeKey;
}

export async function saveShiftRoomOverride({
  date,
  shift,
  roomId,
  capacity,
  rows,
  username = ""
}) {
  if (!date) throw new Error("Exam Date required for shift override");
  if (!roomId) throw new Error("Room selection required");

  const parsedRows = normalizeRows(rows);
  const finalCap = Number(capacity) > 0 ? Number(capacity) : rowsCapacity(parsedRows);

  await saveCenterRecord(`roomOverrides/${shiftKey(date, shift)}`, roomId, {
    Username: username,
    Capacity: finalCap,
    Row: JSON.stringify(parsedRows),
    updatedAt: new Date().toISOString()
  });
}

export async function resetShiftRoomOverride(date, shift, roomId) {
  const centreCode = await getMyCentreCode();
  await remove(ref(rtdb, `centers/${centreCode}/roomOverrides/${shiftKey(date, shift)}/${roomId}`));
}
