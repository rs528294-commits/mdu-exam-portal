import {
  readCenterSection,
  saveCenterRecord,
  subscribeCenterSection
} from "./center-db.service.js";

function normalizeRoom(key, raw = {}) {
  const roomName = String(raw["Room Name"] ?? raw.roomName ?? raw.name ?? "").trim();
  const capacity = Number(raw.Capacity ?? raw.capacity ?? 0) || 0;
  const rowsRaw = raw.Row ?? raw.rows ?? "[]";
  let rows = rowsRaw;
  if (typeof rowsRaw === "string") {
    try {
      rows = JSON.parse(rowsRaw);
    } catch (_) {
      rows = rowsRaw;
    }
  }

  return {
    id: key,
    roomName,
    capacity,
    rows,
    username: raw.Username ?? raw.username ?? ""
  };
}

export async function listRooms() {
  const data = await readCenterSection("rooms");
  return Object.entries(data || {})
    .map(([key, val]) => normalizeRoom(key, val))
    .sort((a, b) => a.roomName.localeCompare(b.roomName, undefined, { numeric: true }));
}

export function subscribeRooms(callback) {
  return subscribeCenterSection("rooms", (data) => {
    const list = Object.entries(data || {})
      .map(([key, val]) => normalizeRoom(key, val))
      .sort((a, b) => a.roomName.localeCompare(b.roomName, undefined, { numeric: true }));
    callback(list);
  });
}

export async function saveRoom({ id = "", roomName, capacity, rows, username = "" }) {
  const cleanName = String(roomName || "").trim();
  if (!cleanName) throw new Error("Room Name required");

  const safeKey =
    id ||
    `room_${cleanName.toLowerCase().replace(/[^a-z0-9]+/g, "_")}_${Date.now()}`;

  const payload = {
    Username: username,
    "Room Name": cleanName,
    Capacity: Number(capacity) || 0,
    Row: typeof rows === "string" ? rows.trim() : JSON.stringify(rows || [])
  };

  await saveCenterRecord("rooms", safeKey, payload);
  return safeKey;
}
