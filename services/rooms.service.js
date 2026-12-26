import { ref, get, set, remove, onValue } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { rtdb } from "../config/firebase-config.js";
import {
  getMyCentreCode,
  getMyUsername,
  normDateISO,
  normShift,
  makeFrameKey,
  normUser
} from "./center-db.service.js";

export function normalizeRows(rawRows) {
  if (Array.isArray(rawRows)) {
    return rawRows.map((v) => Math.max(0, Number(v) || 0));
  }
  if (typeof rawRows === "string") {
    const s = rawRows.trim();
    if (!s) return [7, 7, 7, 7];
    try {
      const parsed = JSON.parse(s);
      if (Array.isArray(parsed)) return parsed.map((v) => Math.max(0, Number(v) || 0));
    } catch (_) {}
    const nums = s.split(/[,\s]+/).map((x) => Number(x)).filter((n) => !Number.isNaN(n));
    if (nums.length) return nums.map((v) => Math.max(0, v));
  }
  return [7, 7, 7, 7];
}

export function rowsCapacity(rows) {
  return normalizeRows(rows).reduce((sum, n) => sum + n, 0);
}

export function roomKeyFromName(name) {
  const clean = String(name ?? "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  return clean || `room_${Date.now()}`;
}

function parseRoomEntry(id, raw) {
  if (!raw || typeof raw !== "object") return null;
  const roomName = String(raw.roomName ?? raw["Room Name"] ?? raw.name ?? id ?? "").trim();
  if (!roomName) return null;
  const rows = normalizeRows(raw.rows ?? raw.Row ?? raw.RowConfig ?? [7, 7, 7, 7]);
  const capacity = Number(raw.capacity ?? raw.Capacity ?? rowsCapacity(rows)) || rowsCapacity(rows);
  const order = Number(raw.order ?? raw.Order ?? 999999);
  const username = String(raw.username ?? raw.Username ?? "").trim();
  return {
    id: String(id || roomKeyFromName(roomName)),
    roomName,
    capacity,
    rows,
    order: Number.isNaN(order) ? 999999 : order,
    username
  };
}

export function subscribeRoomsMaster(callback, usernameFilter = "") {
  let active = true;
  let offFn = null;
  const targetUser = normUser(usernameFilter || getMyUsername());

  getMyCentreCode().then((code) => {
    if (!active) return;
    const rRef = ref(rtdb, `centers/${code}/rooms`);
    offFn = onValue(
      rRef,
      (snap) => {
        if (!active) return;
        const val = snap.exists() ? snap.val() : null;
        const all = [];
        const userOnly = [];

        if (Array.isArray(val)) {
          val.forEach((entry, idx) => {
            const parsed = parseRoomEntry(String(idx), entry);
            if (!parsed) return;
            all.push(parsed);
            if (!targetUser || !parsed.username || normUser(parsed.username) === targetUser) {
              userOnly.push(parsed);
            }
          });
        } else if (val && typeof val === "object") {
          Object.entries(val).forEach(([k, entry]) => {
            const parsed = parseRoomEntry(k, entry);
            if (!parsed) return;
            all.push(parsed);
            if (!targetUser || !parsed.username || normUser(parsed.username) === targetUser) {
              userOnly.push(parsed);
            }
          });
        }

        const list = userOnly.length ? userOnly : all;
        list.sort((a, b) => (a.order - b.order) || a.roomName.localeCompare(b.roomName));
        callback(list);
      },
      () => {
        if (active) callback([]);
      }
    );
  });

  return () => {
    active = false;
    if (typeof offFn === "function") offFn();
  };
}

export async function saveMasterRoom({ id, roomName, capacity, rows, username, order }) {
  const cleanName = String(roomName ?? "").trim();
  if (!cleanName) throw new Error("Room name zaroori hai.");

  const normR = normalizeRows(rows);
  const cap = Number(capacity) || rowsCapacity(normR);
  const code = await getMyCentreCode();
  const user = String(username || getMyUsername() || "Pawan").trim();
  const roomId = String(id || "").trim() || roomKeyFromName(cleanName);

  const payload = {
    id: roomId,
    roomName: cleanName,
    "Room Name": cleanName,
    capacity: cap,
    Capacity: cap,
    rows: normR,
    Row: JSON.stringify(normR),
    username: user,
    Username: user,
    order: Number(order) || Date.now(),
    Order: Number(order) || Date.now(),
    updatedAt: new Date().toISOString()
  };

  await set(ref(rtdb, `centers/${code}/rooms/${roomId}`), payload);
  return payload;
}

export async function reorderMasterRooms(roomsList, username) {
  const code = await getMyCentreCode();
  const user = String(username || getMyUsername() || "Pawan").trim();
  const updates = {};
  (roomsList || []).forEach((r, idx) => {
    const id = r.id || roomKeyFromName(r.roomName);
    const normR = normalizeRows(r.rows);
    const cap = Number(r.capacity) || rowsCapacity(normR);
    updates[id] = {
      id,
      roomName: r.roomName,
      "Room Name": r.roomName,
      capacity: cap,
      Capacity: cap,
      rows: normR,
      Row: JSON.stringify(normR),
      username: r.username || user,
      Username: r.username || user,
      order: idx + 1,
      Order: idx + 1,
      updatedAt: new Date().toISOString()
    };
  });
  await set(ref(rtdb, `centers/${code}/rooms`), updates);
}

export async function deleteMasterRoom(roomId) {
  if (!roomId) return;
  const code = await getMyCentreCode();
  await remove(ref(rtdb, `centers/${code}/rooms/${roomId}`));
}

export function subscribeShiftRoomOverrides(dateStr, shiftStr, callback) {
  let active = true;
  let offFn = null;
  const fk = makeFrameKey(dateStr, shiftStr);

  getMyCentreCode().then((code) => {
    if (!active) return;
    const oRef = ref(rtdb, `centers/${code}/roomOverrides/${fk}`);
    offFn = onValue(
      oRef,
      (snap) => {
        if (!active) return;
        callback(snap.exists() ? snap.val() || {} : {});
      },
      () => {
        if (active) callback({});
      }
    );
  });

  return () => {
    active = false;
    if (typeof offFn === "function") offFn();
  };
}

export async function saveShiftRoomOverride({ date, shift, roomId, capacity, rows, username }) {
  if (!roomId) throw new Error("Room select karein.");
  const dISO = normDateISO(date);
  const sh = normShift(shift);
  const fk = makeFrameKey(dISO, sh);
  const normR = normalizeRows(rows);
  const cap = Number(capacity) || rowsCapacity(normR);
  const code = await getMyCentreCode();

  await set(ref(rtdb, `centers/${code}/roomOverrides/${fk}/${roomId}`), {
    roomId,
    date: dISO,
    shift: sh,
    capacity: cap,
    Capacity: cap,
    rows: normR,
    Row: JSON.stringify(normR),
    username: String(username || getMyUsername() || "Pawan").trim(),
    updatedAt: new Date().toISOString()
  });
}

export async function resetShiftRoomOverride(date, shift, roomId) {
  if (!roomId) return;
  const fk = makeFrameKey(date, shift);
  const code = await getMyCentreCode();
  await remove(ref(rtdb, `centers/${code}/roomOverrides/${fk}/${roomId}`));
}

export async function loadEffectiveRoomsForFrame(dateStr, shiftStr, usernameFilter = "") {
  const code = await getMyCentreCode();
  const fk = makeFrameKey(dateStr, shiftStr);
  const targetUser = normUser(usernameFilter || getMyUsername());

  const [roomsSnap, ovSnap] = await Promise.all([
    get(ref(rtdb, `centers/${code}/rooms`)).catch(() => null),
    get(ref(rtdb, `centers/${code}/roomOverrides/${fk}`)).catch(() => null)
  ]);

  const rawRooms = roomsSnap?.exists() ? roomsSnap.val() : {};
  const overrides = ovSnap?.exists() ? ovSnap.val() || {} : {};

  const list = [];
  if (rawRooms && typeof rawRooms === "object") {
    Object.entries(rawRooms).forEach(([k, entry]) => {
      const base = parseRoomEntry(k, entry);
      if (!base) return;
      if (targetUser && base.username && normUser(base.username) !== targetUser) return;
      const ov = overrides[base.id];
      const rows = ov ? normalizeRows(ov.rows ?? ov.Row ?? base.rows) : base.rows;
      const capacity = ov ? Number(ov.capacity ?? ov.Capacity ?? rowsCapacity(rows)) : base.capacity;
      list.push({
        ...base,
        rows,
        capacity,
        isOverride: Boolean(ov)
      });
    });
  }

  list.sort((a, b) => (a.order - b.order) || a.roomName.localeCompare(b.roomName));
  return list;
}
