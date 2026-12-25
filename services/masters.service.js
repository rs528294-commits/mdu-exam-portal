import { readPath, safeKey } from "./rtdb.client.js";

const toArray = (val) => {
  if (!val) return [];
  return Array.isArray(val) ? val.filter(Boolean) : Object.values(val);
};

export async function loadMastersSummary(username) {
  const u = safeKey(username);
  const masters = (await readPath(`masters/${u}`)) || {};
  return {
    staff: toArray(masters.staff).length,
    rooms: toArray(masters.rooms).length,
    schedule: toArray(masters.schedule).length,
    students: toArray(masters.students).length
  };
}
