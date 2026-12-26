import { rtdb } from "../config/firebase-config.js";
import { ref, get } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { getMyCentreCode, normUser } from "./center-db.service.js";

function countEntries(val) {
  if (!val || typeof val !== "object") return 0;
  return Array.isArray(val) ? val.filter(Boolean).length : Object.keys(val).length;
}

export async function loadMastersSummary(usernameFallback = "") {
  let centreCode = "";
  try {
    centreCode = await getMyCentreCode();
  } catch (_) {
    const u = normUser(usernameFallback);
    if (u === "pawan") centreCode = "819";
    if (u === "gckharkhoda") centreCode = "929";
  }

  if (!centreCode) {
    return { staff: 0, rooms: 0, schedule: 0, students: 0 };
  }

  const base = `centers/${centreCode}`;
  const [staffSnap, roomsSnap, scheduleSnap, legacySchedSnap, studentsSnap] = await Promise.all([
    get(ref(rtdb, `${base}/staff`)).catch(() => null),
    get(ref(rtdb, `${base}/rooms`)).catch(() => null),
    get(ref(rtdb, `${base}/schedule`)).catch(() => null),
    get(ref(rtdb, `${base}/examSchedule`)).catch(() => null),
    get(ref(rtdb, `${base}/students`)).catch(() => null)
  ]);

  const schedVal = scheduleSnap?.exists()
    ? scheduleSnap.val()
    : (legacySchedSnap?.exists() ? legacySchedSnap.val() : null);

  return {
    staff: countEntries(staffSnap?.exists() ? staffSnap.val() : null),
    rooms: countEntries(roomsSnap?.exists() ? roomsSnap.val() : null),
    schedule: countEntries(schedVal),
    students: countEntries(studentsSnap?.exists() ? studentsSnap.val() : null)
  };
}
