import { subscribeCenterSection } from "./center-db.service.js";
import { normShift, normalizeQpid } from "./master-control.service.js";
import { normalizeDateISO } from "./seating.service.js";

function toList(obj = {}) {
  return Object.values(obj || {}).filter((x) => x && typeof x === "object");
}

export function buildConsolidatedStrength({ scheduleRaw, studentsRaw, fromDate = "", toDate = "", shiftFilter = "ALL" }) {
  const fISO = normalizeDateISO(fromDate);
  const tISO = normalizeDateISO(toDate);
  const sFilt = String(shiftFilter || "ALL").trim().toLowerCase();

  const studentsByCode = {};
  toList(studentsRaw).forEach((s) => {
    const roll = String(s.roll ?? s["Roll No"] ?? s.RollNo ?? "").trim();
    const code = normalizeQpid(s.code ?? s.paperCode ?? s["Paper Code"] ?? "");
    if (!roll || !code) return;
    const course = String(s.course ?? s.Course ?? "-").trim();
    const sem = String(s.sem ?? s.semester ?? s.Semester ?? "-").trim();
    const subject = String(s.subject ?? s["Subject Name"] ?? "-").trim();
    if (!studentsByCode[code]) studentsByCode[code] = {};
    const cKey = `${course}||${sem}||${subject}`;
    if (!studentsByCode[code][cKey]) {
      studentsByCode[code][cKey] = { course, sem, code, subject, count: 0 };
    }
    studentsByCode[code][cKey].count += 1;
  });

  const dsMap = {};
  toList(scheduleRaw).forEach((sc) => {
    const code = normalizeQpid(sc.code ?? sc.paperCode ?? sc["Paper Code"] ?? "");
    const date = normalizeDateISO(sc.date ?? sc["Exam Date"] ?? sc.Date ?? "");
    const shift = normShift(sc.shift ?? sc.Shift ?? "Morning");
    if (!code || !date) return;
    if (fISO && date < fISO) return;
    if (tISO && date > tISO) return;
    if (sFilt !== "all" && !shift.toLowerCase().includes(sFilt)) return;

    const dsKey = `${date}||${shift}`;
    if (!dsMap[dsKey]) dsMap[dsKey] = { date, shift, seen: new Set(), items: [], shiftTotal: 0 };
    if (dsMap[dsKey].seen.has(code)) return;
    dsMap[dsKey].seen.add(code);

    const combos = studentsByCode[code];
    if (combos) {
      Object.values(combos).forEach((entry) => {
        dsMap[dsKey].items.push(entry);
        dsMap[dsKey].shiftTotal += entry.count;
      });
    } else {
      dsMap[dsKey].items.push({ course: "-", sem: "-", code, subject: "No Students Found", count: 0 });
    }
  });

  const groups = Object.values(dsMap).sort((a, b) =>
    a.date.localeCompare(b.date) || (a.shift === "Morning" ? -1 : 1)
  );
  const grandTotal = groups.reduce((acc, g) => acc + g.shiftTotal, 0);
  return { groups, grandTotal };
}

export function subscribeStrengthSources(callback) {
  let examRaw = null, schedRaw = null, studentsRaw = null, seatingsRaw = null;
  const emit = () => {
    const scheduleRaw = { ...(schedRaw || {}), ...(examRaw || {}) };
    callback({ scheduleRaw, studentsRaw, seatingsRaw });
  };
  const u1 = subscribeCenterSection("examSchedule", (r) => { examRaw = r || null; emit(); });
  const u2 = subscribeCenterSection("schedule", (r) => { schedRaw = r || null; emit(); });
  const u3 = subscribeCenterSection("students", (r) => { studentsRaw = r || null; emit(); });
  const u4 = subscribeCenterSection("seatings", (r) => { seatingsRaw = r || null; emit(); });
  return () => { u1?.(); u2?.(); u3?.(); u4?.(); };
}
```[cite: 17]

Ise `services/strength.service.js` mein paste karke save kar lein aur `Ctrl + Shift + R` se refresh karke `02-01-2027` ka statement check karein.
