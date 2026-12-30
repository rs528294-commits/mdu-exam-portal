import { ref, get, set } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { rtdb } from "../config/firebase-config.js";

function esc(v) {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function normDateISO(val) {
  if (!val && val !== 0) return "";
  const s = String(val).trim();
  if (/^\d{4}[-/]\d{2}[-/]\d{2}/.test(s)) return s.slice(0, 10).replace(/\//g, "-");
  const m = s.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : s.slice(0, 10);
}

function normShift(val) {
  const s = String(val || "Morning").trim().toLowerCase();
  return s.includes("even") || s === "e" ? "Evening" : "Morning";
}

function isTruthy(v) {
  if (v === true || v === 1) return true;
  if (!v) return false;
  const s = String(v).trim().toLowerCase();
  return s === "true" || s === "1" || s === "yes";
}

function normUser(u) {
  return String(u || "pawan").trim().toLowerCase();
}

function normName(n) {
  return String(n ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}

function looseName(n) {
  return normName(n)
    .replace(/\b(dr|sh|shri|smt|ms|mrs|mr|prof|er)\.?\s+/gi, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function extractBenId(obj) {
  if (!obj || typeof obj !== "object") return "";
  const raw =
    obj.beneficiaryId ??
    obj.BeneficiaryId ??
    obj.beneficiaryID ??
    obj["Beneficiary ID"] ??
    obj.benId ??
    obj.ben_id ??
    obj["Ben ID"] ??
    obj.ben ??
    "";
  return String(raw).replace(/\s+/g, " ").trim().toUpperCase();
}

function fmtDate(iso) {
  const p = String(iso || "").split("-");
  return p.length === 3 && p[0].length === 4 ? `${p[2]}-${p[1]}-${p[0]}` : iso || "";
}

function fmtShort(iso) {
  const p = String(iso || "").split("-");
  return p.length === 3 && p[0].length === 4 ? `${p[2]}-${p[1]}` : iso || "";
}

function isSunday(iso) {
  const p = String(iso || "").split("-");
  if (p.length !== 3) return false;
  return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2])).getDay() === 0;
}

function numberToIndianWords(num) {
  let n = Math.round(Number(num) || 0);
  if (n === 0) return "ZERO ONLY";
  const ones = ["", "ONE", "TWO", "THREE", "FOUR", "FIVE", "SIX", "SEVEN", "EIGHT", "NINE", "TEN", "ELEVEN", "TWELVE", "THIRTEEN", "FOURTEEN", "FIFTEEN", "SIXTEEN", "SEVENTEEN", "EIGHTEEN", "NINETEEN"];
  const tens = ["", "", "TWENTY", "THIRTY", "FORTY", "FIFTY", "SIXTY", "SEVENTY", "EIGHTY", "NINETY"];
  const two = (x) => (x < 20 ? ones[x] : tens[Math.floor(x / 10)] + (x % 10 ? " " + ones[x % 10] : ""));
  const three = (x) => (x < 100 ? two(x) : ones[Math.floor(x / 100)] + " HUNDRED" + (x % 100 ? " " + two(x % 100) : ""));
  let out = "";
  const cr = Math.floor(n / 10000000); n %= 10000000;
  const lk = Math.floor(n / 100000); n %= 100000;
  const th = Math.floor(n / 1000); n %= 1000;
  if (cr) out += three(cr) + " CRORE ";
  if (lk) out += two(lk) + " LAKH ";
  if (th) out += two(th) + " THOUSAND ";
  if (n) out += three(n);
  return out.trim() + " ONLY";
}

function getStandardRate(roleStr) {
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

function extractBillingLock(raw, dateStr, shiftStr) {
  if (!raw || typeof raw !== "object") return false;
  const dt = normDateISO(dateStr);
  const sh = normShift(shiftStr).toLowerCase();
  const fk = `${dt}_${sh}`;
  const entry = Object.entries(raw).find(([k]) => String(k).trim().toLowerCase() === fk)?.[1];
  if (entry && typeof entry === "object") {
    if (entry.billing && typeof entry.billing === "object") return isTruthy(entry.billing.locked);
    if (entry.billing !== undefined) return isTruthy(entry.billing);
  }
  return Object.values(raw).some((item) => {
    if (!item || typeof item !== "object") return false;
    const mod = String(item.ModuleKey ?? item.moduleKey ?? "").trim().toLowerCase();
    return (
      mod === "billing" &&
      normDateISO(item.Date ?? item.date) === dt &&
      String(item.Shift ?? item.shift ?? "").trim().toLowerCase() === sh &&
      isTruthy(item.IsLocked ?? item.isLocked ?? item.locked)
    );
  });
}

function flattenDutyRosterNode(raw) {
  const out = [];
  if (!raw || typeof raw !== "object") return out;
  Object.values(raw).forEach((row) => {
    if (!row || typeof row !== "object") return;
    const name = String(row.StaffName ?? row.staffName ?? row.name ?? "").replace(/\s+/g, " ").trim();
    const date = normDateISO(row.Date ?? row.date ?? "");
    const shift = normShift(row.Shift ?? row.shift ?? "Morning");
    if (!name || !date) return;
    out.push({
      date,
      shift,
      strength: Number(row.ShiftStrength ?? row.shiftStrength ?? 0) || 0,
      name,
      room: String(row.RoomAssigned ?? row.room ?? "").trim(),
      role: String(row.EffectiveRole ?? row.role ?? row.BaseDesignation ?? "Assistant").trim(),
      baseDesig: String(row.BaseDesignation ?? row.baseDesig ?? row.EffectiveRole ?? "Assistant").trim()
    });
  });
  return out;
}

function flattenDutyAssignmentsNode(raw) {
  const out = [];
  if (!raw || typeof raw !== "object") return out;
  Object.entries(raw).forEach(([frameKey, frameMap]) => {
    if (!frameMap || typeof frameMap !== "object") return;
    const m = String(frameKey).match(/^(\d{4}-\d{2}-\d{2})_(morning|evening)$/i);
    Object.values(frameMap).forEach((item) => {
      if (!item || typeof item !== "object") return;
      const name = String(item.staffName ?? item.StaffName ?? item.name ?? "").replace(/\s+/g, " ").trim();
      const date = normDateISO(item.date ?? item.Date ?? (m ? m[1] : ""));
      const shift = normShift(item.shift ?? item.Shift ?? (m ? m[2] : "Morning"));
      if (!name || !date) return;
      out.push({
        date,
        shift,
        strength: Number(item.seats ?? item.shiftStrength ?? 0) || 0,
        name,
        room: String(item.room ?? item.RoomAssigned ?? "").trim(),
        role: String(item.role ?? item.EffectiveRole ?? "Assistant").trim(),
        baseDesig: String(item.role ?? item.BaseDesignation ?? "Assistant").trim()
      });
    });
  });
  return out;
}

function flattenDutyPlansNode(raw) {
  const out = [];
  if (!raw || typeof raw !== "object") return out;
  Object.entries(raw).forEach(([frameKey, node]) => {
    if (!node || typeof node !== "object") return;
    const m = String(frameKey).match(/^(\d{4}-\d{2}-\d{2})_(morning|evening)$/i);
    const date = normDateISO(node.date ?? node.Date ?? (m ? m[1] : ""));
    const shift = normShift(node.shift ?? node.Shift ?? (m ? m[2] : "Morning"));
    const strength = Number(node.shiftStrength ?? node.ShiftStrength ?? 0) || 0;
    const assigns = node.assignments || node.dutyAssignments || {};
    if (assigns && typeof assigns === "object") {
      Object.entries(assigns).forEach(([name, val]) => {
        const obj = typeof val === "object" && val !== null ? val : { room: String(val || "") };
        const cleanName = String(obj.name ?? obj.StaffName ?? name ?? "").replace(/\s+/g, " ").trim();
        if (!cleanName || !date) return;
        out.push({
          date,
          shift,
          strength,
          name: cleanName,
          room: String(obj.room ?? obj.RoomAssigned ?? "").trim(),
          role: String(obj.role ?? obj.EffectiveRole ?? obj.baseDesig ?? "Assistant").trim(),
          baseDesig: String(obj.baseDesig ?? obj.BaseDesignation ?? obj.role ?? "Assistant").trim()
        });
      });
    }
  });
  return out;
}

export function mountBillingModule(container, ctx = {}) {
  const prof = window.mduPortal?.getProfile?.() || {};
  const centreCode = String(ctx.centreCode || prof.centreCode || "819").trim();
  const userKey = normUser(ctx.username || prof.username || "pawan");
  const lockDate = normDateISO(ctx.frame?.date) || new Date().toISOString().slice(0, 10);
  const lockShift = normShift(ctx.frame?.shift || "Morning");
  const rangeStorageKey = `mdu_bill_range_${centreCode}_${userKey}`;

  let isLocked = false;
  let lastBundle = null;
  let printOrient = "landscape";

  container.innerHTML = `
    <style>
      .bill-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; margin: 10px 0; }
      .bill-sheet { background: #fff; color: #000; border: 1.5px solid #000; padding: 15px 18px; font-family: "Times New Roman", Times, serif; margin-bottom: 18px; }
      .bill-sheet table { width: 100%; border-collapse: collapse; text-align: center; }
      .bill-sheet th, .bill-sheet td { border: 1px solid #000; padding: 3px 5px; }
      .bill-dates-grid { display: flex; flex-wrap: wrap; gap: 8px; max-height: 150px; overflow: auto; }
    </style>

    <div class="subbox row" style="justify-content:space-between;">
      <div class="row">
        <h3 style="margin:0;">5. 3-Category Billing</h3>
        <span id="billLockBadge" class="badge badge-base">Unlocked</span>
      </div>
      <div class="row">
        <button type="button" id="billLockBtn" class="warn">Lock Module</button>
      </div>
    </div>

    <div id="billErr" class="err"></div>
    <div id="billOk" class="ok"></div>

    <div class="subbox">
      <div class="row" style="margin-bottom:8px;">
        <label class="small fw-bold">From: <input id="billFrom" type="date" /></label>
        <label class="small fw-bold">To: <input id="billTo" type="date" /></label>
        <input id="billTitle" value="UG/PG Dec-2026" placeholder="Session Title" style="width:160px;" />
        <input id="billTypist" placeholder="Seating Plan Typist" style="width:180px;" />
        <button type="button" id="billLoadDatesBtn" class="secondary">Load Saved Dates</button>
      </div>
      <div class="row" style="margin-bottom:8px;">
        <label class="small fw-bold"><input type="checkbox" id="billOpenClose" checked /> Include Opening &amp; Closing Duty</label>
        <select id="billOpenCs"><option value="__AUTO__">Opening CS (Auto)</option><option value="__NONE__">None</option></select>
        <select id="billCloseCs"><option value="__AUTO__">Closing CS (Auto)</option><option value="__NONE__">None</option></select>
        <select id="billOpenClk"><option value="__AUTO__">Opening Clerk (Auto)</option><option value="__NONE__">None</option></select>
        <select id="billCloseClk"><option value="__AUTO__">Closing Clerk (Auto)</option><option value="__NONE__">None</option></select>
      </div>
      <div id="billDatesBox" class="subbox hidden">
        <div class="row" style="justify-content:space-between;margin-bottom:6px;">
          <strong class="small">Date-wise Double Payment Control</strong>
          <span id="billDaysBadge" class="badge badge-base">0 Days</span>
        </div>
        <div id="billDatesGrid" class="bill-dates-grid"></div>
      </div>
    </div>

    <div class="bill-grid">
      <div class="subbox"><b>Category 1</b><div class="small">Supdt.-in-Chief (@ ₹250)</div><button type="button" class="bill-gen" data-m="CAT1" style="margin-top:8px;width:100%;">Generate CS Bill</button></div>
      <div class="subbox"><b>Category 2</b><div class="small">Consolidated Matrix Bill</div><button type="button" class="bill-gen secondary" data-m="CAT2" style="margin-top:8px;width:100%;">Generate Consolidated Bill</button></div>
      <div class="subbox"><b>Category 3</b><div class="small">Chief Clerk (@ ₹160)</div><button type="button" class="bill-gen ghost" data-m="CAT3" style="margin-top:8px;width:100%;">Generate Chief Clerk Bill</button></div>
    </div>

    <div class="subbox row" style="justify-content:space-between;">
      <div class="row">
        <button type="button" class="bill-gen secondary" data-m="SEATING">Seating Typing Bill (₹30/₹50)</button>
        <button type="button" class="bill-gen ghost" data-m="BEN">Beneficiary ID Sheet</button>
      </div>
      <button type="button" class="bill-gen" data-m="EXCEL_ALL">Download All-in-One Excel (.xlsx)</button>
    </div>

    <div id="billPreviewCard" class="subbox hidden" style="margin-top:12px;">
      <div class="row" style="justify-content:space-between;margin-bottom:8px;">
        <strong id="billPreviewTitle">Bill Preview</strong>
        <div class="row">
          <button type="button" id="billPrintBtn" class="secondary">Print / Save PDF</button>
          <button type="button" id="billExcelBtn">Export Excel (.xlsx)</button>
        </div>
      </div>
      <div id="billPreviewArea"></div>
    </div>
  `;

  const setErr = (m) => {
    container.querySelector("#billErr").textContent = m || "";
    if (m) container.querySelector("#billOk").textContent = "";
  };
  const setOk = (m) => {
    container.querySelector("#billOk").textContent = m || "";
    if (m) container.querySelector("#billErr").textContent = "";
  };

  const fromEl = container.querySelector("#billFrom");
  const toEl = container.querySelector("#billTo");

  function saveRangeLocal() {
    try {
      localStorage.setItem(rangeStorageKey, JSON.stringify({
        fromDate: normDateISO(fromEl.value),
        toDate: normDateISO(toEl.value)
      }));
    } catch (_) {}
  }

  function restoreRangeLocal() {
    try {
      const raw = localStorage.getItem(rangeStorageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.fromDate) fromEl.value = normDateISO(parsed.fromDate);
        if (parsed?.toDate) toEl.value = normDateISO(parsed.toDate);
      }
    } catch (_) {}
    if (!fromEl.value) fromEl.value = "2026-12-11";
    if (!toEl.value) toEl.value = "2026-12-31";
  }

  async function readCentreDutyAndStaff() {
    const [
      rosterSnap,
      assignSnap,
      plansSnap,
      legacySnap,
      staffSnap,
      staffMasterSnap,
      mastersStaffSnap,
      staffBenSnap,
      staffBenStoreSnap,
      benSnap,
      userStaffSnap,
      ansSnap,
      locksSnap
    ] = await Promise.all([
      get(ref(rtdb, `centers/${centreCode}/dutyRoster`)).catch(() => null),
      get(ref(rtdb, `centers/${centreCode}/dutyAssignments`)).catch(() => null),
      get(ref(rtdb, `centers/${centreCode}/dutyPlans`)).catch(() => null),
      get(ref(rtdb, `centers/${centreCode}/Duty_State_Store`)).catch(() => null),
      get(ref(rtdb, `centers/${centreCode}/staff`)).catch(() => null),
      get(ref(rtdb, `centers/${centreCode}/staffMaster`)).catch(() => null),
      get(ref(rtdb, `centers/${centreCode}/masters/staff`)).catch(() => null),
      get(ref(rtdb, `centers/${centreCode}/staffBeneficiaries`)).catch(() => null),
      get(ref(rtdb, `centers/${centreCode}/staffBeneficiaryStore`)).catch(() => null),
      get(ref(rtdb, `centers/${centreCode}/beneficiaries`)).catch(() => null),
      get(ref(rtdb, `users/${userKey}/staff`)).catch(() => null),
      get(ref(rtdb, `centers/${centreCode}/answerBooks`)).catch(() => null),
      get(ref(rtdb, `centers/${centreCode}/locks`)).catch(() => null)
    ]);

    if (locksSnap?.exists()) {
      isLocked = extractBillingLock(locksSnap.val(), lockDate, lockShift);
      container.querySelector("#billLockBadge").textContent = isLocked ? "Locked" : "Unlocked";
      container.querySelector("#billLockBtn").textContent = isLocked ? "Unlock Module" : "Lock Module";
    }

    const mergedRecs = new Map();
    const pushRecs = (list) => {
      (list || []).forEach((r) => {
        if (!r || !r.date || !r.name) return;
        const k = `${r.date}||${r.shift}||${normName(r.name)}`;
        if (!mergedRecs.has(k)) mergedRecs.set(k, r);
      });
    };
    if (plansSnap?.exists()) pushRecs(flattenDutyPlansNode(plansSnap.val()));
    if (rosterSnap?.exists()) pushRecs(flattenDutyRosterNode(rosterSnap.val()));
    if (assignSnap?.exists()) pushRecs(flattenDutyAssignmentsNode(assignSnap.val()));
    if (legacySnap?.exists()) pushRecs(flattenDutyRosterNode(legacySnap.val()));
    const records = [...mergedRecs.values()];

    const answerStrength = {};
    if (ansSnap?.exists()) {
      Object.values(ansSnap.val() || {}).forEach((row) => {
        if (!row || typeof row !== "object") return;
        const dt = normDateISO(row["Exam Date"] ?? row.date ?? "");
        const sh = normShift(row.Shift ?? row.shift ?? "Morning");
        const cnt = Number(row["Present Students (Base Sheets)"] ?? row.presentCount ?? 0) || 0;
        if (dt) answerStrength[`${dt}||${sh}`] = Math.max(answerStrength[`${dt}||${sh}`] || 0, cnt);
      });
    }

    const benExact = new Map();
    const benLoose = new Map();
    const registerBen = (name, ben) => {
      const cleanBen = String(ben || "").trim().toUpperCase();
      if (!name || !cleanBen) return;
      const ek = normName(name);
      const lk = looseName(name);
      if (ek && !benExact.has(ek)) benExact.set(ek, cleanBen);
      if (lk && !benLoose.has(lk)) benLoose.set(lk, cleanBen);
    };

    const ingestStaffNode = (snap) => {
      if (!snap?.exists()) return;
      const val = snap.val();
      if (Array.isArray(val)) {
        val.forEach((s) => s && registerBen(s.name ?? s.Name ?? s.staffName, extractBenId(s)));
      } else if (val && typeof val === "object") {
        Object.entries(val).forEach(([k, s]) => {
          if (s && typeof s === "object") registerBen(s.name ?? s.Name ?? s.staffName ?? k, extractBenId(s));
          else if (typeof s === "string") registerBen(k, s);
        });
      }
    };

    [staffSnap, staffMasterSnap, mastersStaffSnap, userStaffSnap, staffBenSnap, staffBenStoreSnap, benSnap].forEach(ingestStaffNode);

    // Fallback: scan localStorage for any cached staff/beneficiary maps saved by the portal
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i) || "";
        if (!/staff|ben/i.test(key)) continue;
        const raw = localStorage.getItem(key);
        if (!raw) continue;
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          parsed.forEach((s) => s && typeof s === "object" && registerBen(s.name ?? s.Name ?? s.staffName, extractBenId(s)));
        } else if (parsed && typeof parsed === "object") {
          Object.entries(parsed).forEach(([k, v]) => {
            if (v && typeof v === "object") registerBen(v.name ?? v.Name ?? v.staffName ?? k, extractBenId(v));
            else if (typeof v === "string") registerBen(k, v);
          });
        }
      }
    } catch (_) {}

    const staffList = Object.values(staffSnap?.exists() ? staffSnap.val() : {})
      .filter((s) => s && (s.name || s.Name))
      .map((s) => {
        const name = String(s.name ?? s.Name).replace(/\s+/g, " ").trim();
        const ben = extractBenId(s) || benExact.get(normName(name)) || benLoose.get(looseName(name)) || "";
        return {
          name,
          designation: String(s.designation ?? s.Designation ?? "Assistant").trim(),
          beneficiaryId: ben
        };
      });

    return { records, staffList, answerStrength, benExact, benLoose };
  }

  function populateOfficerSelects(staffList, records) {
    const cs = new Set(), clk = new Set(), all = new Set();
    staffList.forEach((s) => {
      all.add(s.name);
      const d = s.designation.toLowerCase();
      if (d.includes("centre supdt") || d.includes("center supdt") || d.includes("centre superintendent")) cs.add(s.name);
      if (d.includes("clerk")) clk.add(s.name);
    });
    records.forEach((r) => {
      all.add(r.name);
      const d = r.role.toLowerCase();
      if (d.includes("centre supdt") || d.includes("center supdt")) cs.add(r.name);
      if (d.includes("clerk")) clk.add(r.name);
    });
    const fill = (id, label, set) => {
      const el = container.querySelector(id);
      const prev = el.value;
      el.innerHTML =
        `<option value="__AUTO__">${label} (Auto)</option><option value="__NONE__">None</option>` +
        [...set].sort().map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join("");
      if (prev) el.value = prev;
    };
    fill("#billOpenCs", "Opening CS", cs.size ? cs : all);
    fill("#billCloseCs", "Closing CS", cs.size ? cs : all);
    fill("#billOpenClk", "Opening Clerk", clk.size ? clk : all);
    fill("#billCloseClk", "Closing Clerk", clk.size ? clk : all);
  }

  async function loadSavedDoubleTicks() {
    const snap = await get(ref(rtdb, `centers/${centreCode}/billingDoubleDates`)).catch(() => null);
    return snap?.exists() ? snap.val() || {} : {};
  }

  async function saveDoubleTick(dt, type, checked) {
    try {
      await set(ref(rtdb, `centers/${centreCode}/billingDoubleDates/${dt}/${type}`), Boolean(checked));
    } catch (_) {}
  }

  async function loadDates() {
    saveRangeLocal();
    const fDate = normDateISO(fromEl.value);
    const tDate = normDateISO(toEl.value);
    if (!fDate || !tDate || fDate > tDate) return setErr("Valid From aur To date select karein.");

    const { records, staffList } = await readCentreDutyAndStaff();
    populateOfficerSelects(staffList, records);

    const byDate = new Map();
    records.forEach((r) => {
      if (r.date < fDate || r.date > tDate) return;
      byDate.set(r.date, (byDate.get(r.date) || 0) + 1);
    });
    const dates = [...byDate.keys()].sort();
    const box = container.querySelector("#billDatesBox");
    if (!dates.length) {
      box.classList.add("hidden");
      return setErr(`Is date range mein koi saved duty nahi mili (Total RTDB duty rows read: ${records.length}).`);
    }
    setErr("");
    box.classList.remove("hidden");
    container.querySelector("#billDaysBadge").textContent = `${dates.length} Saved Exam Days`;
    const savedTicks = await loadSavedDoubleTicks();
    container.querySelector("#billDatesGrid").innerHTML = dates.map((dt) => {
      const sun = isSunday(dt);
      const tChecked = savedTicks[dt]?.teach !== undefined ? Boolean(savedTicks[dt].teach) : sun;
      const ntChecked = savedTicks[dt]?.nonTeach !== undefined ? Boolean(savedTicks[dt].nonTeach) : sun;
      return `
        <div class="subbox" style="padding:6px 8px;">
          <b>${esc(fmtDate(dt))}</b> ${sun ? '<span class="badge badge-ov">Sun</span>' : ""}
          <label class="small"><input type="checkbox" class="b-td" value="${dt}" ${tChecked ? "checked" : ""} /> Teach Double</label>
          <label class="small"><input type="checkbox" class="b-ntd" value="${dt}" ${ntChecked ? "checked" : ""} /> Non-Teach Double</label>
        </div>
      `;
    }).join("");

    container.querySelectorAll(".b-td").forEach((chk) => {
      chk.addEventListener("change", () => saveDoubleTick(chk.value, "teach", chk.checked));
    });
    container.querySelectorAll(".b-ntd").forEach((chk) => {
      chk.addEventListener("change", () => saveDoubleTick(chk.value, "nonTeach", chk.checked));
    });
  }

  function buildBundle(records, staffList, answerStrength, fDate, tDate, benExact, benLoose) {
    const teachSet = new Set([...container.querySelectorAll(".b-td:checked")].map((x) => x.value));
    const nonTeachSet = new Set([...container.querySelectorAll(".b-ntd:checked")].map((x) => x.value));
    const includeOC = container.querySelector("#billOpenClose").checked;
    const openCs = container.querySelector("#billOpenCs").value;
    const closeCs = container.querySelector("#billCloseCs").value;
    const openClk = container.querySelector("#billOpenClk").value;
    const closeClk = container.querySelector("#billCloseClk").value;

    const filtered = records.filter((r) => r.date >= fDate && r.date <= tDate);
    if (!filtered.length) return null;

    const dates = [...new Set(filtered.map((r) => r.date))].sort();
    const strengthMap = { ...answerStrength };
    const cat1 = {}, cat3 = {}, cat2 = {}, convClaimed = {};

    filtered.forEach((r) => {
      const k = `${r.date}||${r.shift}`;
      strengthMap[k] = Math.max(strengthMap[k] || 0, r.strength || 0);
      const low = r.role.toLowerCase();
      const td = teachSet.has(r.date);
      const ntd = nonTeachSet.has(r.date);

      if (low.includes("supdt.-in-chief") || low.includes("supdt. in chief") || low.includes("chief superintendent")) {
        cat1[r.name] = cat1[r.name] || { name: r.name, role: "Supdt.-in-Chief", rate: 250, byDate: {} };
        cat1[r.name].byDate[r.date] = cat1[r.name].byDate[r.date] || {};
        cat1[r.name].byDate[r.date][r.shift.toLowerCase()] = { isDouble: false };
      } else if (low.includes("chief clerk") || low.includes("clerk-in-chief")) {
        cat3[r.name] = cat3[r.name] || { name: r.name, role: "Clerk-in-Chief", rate: 160, byDate: {} };
        cat3[r.name].byDate[r.date] = cat3[r.name].byDate[r.date] || {};
        cat3[r.name].byDate[r.date][r.shift.toLowerCase()] = { isDouble: ntd };
      } else {
        const disp = normalizeCat2Role(r.role);
        const rate = getStandardRate(disp);
        const isDbl = isTeachingRole(disp) ? td : ntd;
        const key = `${normName(r.name)}||${disp}`;
        cat2[key] = cat2[key] || { name: r.name, role: disp, rate, morning: {}, evening: {}, conv: {} };
        if (r.shift === "Morning") cat2[key].morning[r.date] = { present: true, isDouble: isDbl };
        else cat2[key].evening[r.date] = { present: true, isDouble: isDbl };
        if (isDbl) {
          const pk = normName(r.name);
          convClaimed[pk] = convClaimed[pk] || {};
          if (!convClaimed[pk][r.date]) { convClaimed[pk][r.date] = true; cat2[key].conv[r.date] = true; }
        }
      }
    });

    const ensure = (name, role) => {
      if (!name || name === "__AUTO__" || name === "__NONE__") return;
      const key = `${normName(name)}||${role}`;
      if (!cat2[key]) cat2[key] = { name, role, rate: getStandardRate(role), morning: {}, evening: {}, conv: {} };
    };
    if (includeOC) {
      ensure(openCs, "Centre Supdt."); ensure(closeCs, "Centre Supdt.");
      ensure(openClk, "CENTRE CLERK"); ensure(closeClk, "CENTRE CLERK");
    }

    const roleOrder = { "Centre Supdt.": 1, "Dy. Supdt": 2, ASSISTANT: 3, "CENTRE CLERK": 4, DAFTRI: 5, "WATER MAN": 6, CHOWKIDAR: 7, SWEEPER: 8 };
    let oCs = false, cCs = false, oClk = false, cClk = false, cat2Total = 0;

    const cat2Rows = Object.values(cat2)
      .sort((a, b) => (roleOrder[a.role] || 99) - (roleOrder[b.role] || 99) || a.name.localeCompare(b.name))
      .map((item, idx) => {
        let hasOpen = false, hasClose = false;
        const lowN = normName(item.name);
        if (includeOC) {
          if (item.role === "Centre Supdt.") {
            if (openCs === "__AUTO__" && !oCs) { hasOpen = oCs = true; } else if (normName(openCs) === lowN) hasOpen = true;
            if (closeCs === "__AUTO__" && !cCs) { hasClose = cCs = true; } else if (normName(closeCs) === lowN) hasClose = true;
          } else if (item.role === "CENTRE CLERK") {
            if (openClk === "__AUTO__" && !oClk) { hasOpen = oClk = true; } else if (normName(openClk) === lowN) hasOpen = true;
            if (closeClk === "__AUTO__" && !cClk) { hasClose = cClk = true; } else if (normName(closeClk) === lowN) hasClose = true;
          }
        }
        let mS = 0, mD = 0, eS = 0, eD = 0;
        dates.forEach((dt) => {
          if (item.morning[dt]?.present) { mS++; if (item.morning[dt].isDouble) mD++; }
          if (item.evening[dt]?.present) { eS++; if (item.evening[dt].isDouble) eD++; }
        });
        if (hasOpen) eS++;
        if (hasClose) eS++;
        const totalDuties = mS + mD + eS + eD;
        const conv = Object.keys(item.conv).length * 50;
        const netPayable = totalDuties * item.rate + conv;
        cat2Total += netPayable;
        return { srNo: idx + 1, name: item.name, role: item.role, rate: item.rate, hasOpen, hasClose, morning: item.morning, evening: item.evening, mSingle: mS, mDouble: mD, mGrand: mS + mD, eSingle: eS, eDouble: eD, eGrand: eS + eD, totalDuties, conv, netPayable };
      });

    const packCat = (map) => Object.values(map).map((p) => {
      let s = 0, d = 0;
      const rows = dates.map((dt) => {
        const e = p.byDate[dt];
        if (!e) return null;
        if (e.morning) { s++; if (e.morning.isDouble) d++; }
        if (e.evening) { s++; if (e.evening.isDouble) d++; }
        return { date: dt, morning: e.morning, evening: e.evening };
      }).filter(Boolean);
      const totalDuties = s + d;
      const amount = totalDuties * p.rate;
      return { name: p.name, role: p.role, rate: p.rate, rows, singleDuties: s, doubleDuties: d, totalDuties, amount, amountWords: numberToIndianWords(amount) };
    });

    let seatingTotal = 0;
    const seatingRows = dates.map((dt) => {
      const mStr = strengthMap[`${dt}||Morning`] || 0;
      const eStr = strengthMap[`${dt}||Evening`] || 0;
      const mAmt = mStr ? (mStr > 200 ? 50 : 30) : 0;
      const eAmt = eStr ? (eStr > 200 ? 50 : 30) : 0;
      seatingTotal += mAmt + eAmt;
      return { date: dt, mStr, eStr, mAmt, eAmt, total: mAmt + eAmt };
    });

    const exactMap = benExact || new Map();
    const looseMap = benLoose || new Map();
    staffList.forEach((s) => {
      if (s.beneficiaryId) {
        if (!exactMap.has(normName(s.name))) exactMap.set(normName(s.name), s.beneficiaryId);
        if (!looseMap.has(looseName(s.name))) looseMap.set(looseName(s.name), s.beneficiaryId);
      }
    });
    const lookupBen = (name) => exactMap.get(normName(name)) || looseMap.get(looseName(name)) || "";

    const cat1List = packCat(cat1), cat3List = packCat(cat3);
    const benRows = [
      ...cat1List.map((p) => ({ name: p.name, desig: "Supdt in Centre", amount: p.amount, ben: lookupBen(p.name) })),
      ...cat2Rows.map((r) => ({ name: r.name, desig: r.role, amount: r.netPayable, ben: lookupBen(r.name) })),
      ...cat3List.map((p) => ({ name: p.name, desig: "Clerk-in-Chief", amount: p.amount, ben: lookupBen(p.name) }))
    ];
    if (seatingTotal > 0) {
      const typist = (container.querySelector("#billTypist").value || "Seating Plan").trim();
      benRows.push({ name: typist, desig: "Seating Plan", amount: seatingTotal, ben: lookupBen(typist) });
    }

    return {
      fromDate: fDate, toDate: tDate, dates, strengthMap,
      category1: cat1List,
      category2: { rows: cat2Rows, grandTotal: cat2Total, grandTotalWords: numberToIndianWords(cat2Total) },
      category3: cat3List,
      seatingBill: { rows: seatingRows, grandTotal: seatingTotal, grandTotalWords: numberToIndianWords(seatingTotal) },
      beneficiary: { rows: benRows, grandTotal: benRows.reduce((a, x) => a + x.amount, 0) }
    };
  }

  function renderBillHtml(bundle, mode) {
    const college = (prof.collegeName || "GOVT. COLLEGE SAMPLA").toUpperCase();
    const title = (container.querySelector("#billTitle").value || "UG/PG").trim();
    const fDisp = fmtDate(bundle.fromDate);
    const tDisp = fmtDate(bundle.toDate);

    if (mode === "CAT1" || mode === "CAT3") {
      const list = mode === "CAT1" ? bundle.category1 : bundle.category3;
      const roleHeading = mode === "CAT1" ? "Supdt.-in-Chief" : "Clerk-in-Chief";
      const signTitle = mode === "CAT1" ? "Supdt. In Chief" : "Clerk of Supdt.-in-Chief";
      if (!list.length) return `<div class="err">Is range mein ${esc(roleHeading)} ki koi saved duty nahi mili.</div>`;

      return list.map((p) => `
        <div class="bill-sheet bill-print-sheet" style="font-family:'Times New Roman',Times,serif;color:#000;padding:18px 20px;border:1.5px solid #000;">
          <h4 style="text-align:center;margin:0;font-size:18px;font-weight:700;">OFFICE OF THE PRINCIPAL ${esc(college)}</h4>
          <p style="text-align:center;font-weight:700;font-size:14px;margin:10px 0 14px 0;line-height:1.5;">
            Remuneration Bill in respect of <u>${esc(p.name)}</u> (${esc(college)}) for performing the duty as <b>${esc(roleHeading)}</b> during the Examination held from <b>${esc(fDisp)}</b> to <b>${esc(tDisp)}</b> at Centre No. <b>${esc(centreCode)}</b>.
          </p>
          <table style="width:100%;border-collapse:collapse;font-size:13px;text-align:center;">
            <thead>
              <tr style="background:#f0f0f0;font-weight:700;">
                <th rowspan="2" style="border:1.5px solid #000;padding:5px;width:10%;">Sr. No.</th>
                <th rowspan="2" style="border:1.5px solid #000;padding:5px;width:25%;">Date</th>
                <th colspan="2" style="border:1.5px solid #000;padding:5px;width:40%;">Session</th>
                <th rowspan="2" style="border:1.5px solid #000;padding:5px;width:25%;">No. of Centres in the College</th>
              </tr>
              <tr style="background:#f8f9fa;font-weight:700;">
                <th style="border:1.5px solid #000;padding:4px;">Morning</th>
                <th style="border:1.5px solid #000;padding:4px;">Evening</th>
              </tr>
            </thead>
            <tbody>
              ${p.rows.map((r, i) => `
                <tr>
                  <td style="border:1.5px solid #000;padding:4px;">${i + 1}</td>
                  <td style="border:1.5px solid #000;padding:4px;font-weight:700;">${esc(fmtDate(r.date))}</td>
                  <td style="border:1.5px solid #000;padding:4px;font-weight:700;">${r.morning ? (r.morning.isDouble ? "P (Double)" : "P") : ""}</td>
                  <td style="border:1.5px solid #000;padding:4px;font-weight:700;">${r.evening ? (r.evening.isDouble ? "P (Double)" : "P") : ""}</td>
                  <td style="border:1.5px solid #000;padding:4px;">${i === 0 ? "1" : ""}</td>
                </tr>
              `).join("")}
              <tr style="font-weight:700;background:#f2f2f2;">
                <td colspan="2" style="border:1.5px solid #000;padding:5px;">Total</td>
                <td colspan="2" style="border:1.5px solid #000;padding:5px;">Single: ${p.singleDuties} + Double: ${p.doubleDuties}</td>
                <td style="border:1.5px solid #000;padding:5px;">Total Duty = ${p.totalDuties}</td>
              </tr>
            </tbody>
          </table>
          <div style="margin-top:14px;font-size:14px;font-weight:700;line-height:1.8;">
            <div>Total No. of Duties = ${p.totalDuties} &nbsp;,&nbsp; Rate @ ₹${p.rate}/- Per Session = ${p.totalDuties} × ${p.rate} = ₹${p.amount}/-</div>
            <div>Total Amount of the Bill = ₹${p.amount}/- &nbsp;(Rs. ${esc(p.amountWords)})</div>
          </div>
          <div style="margin-top:8px;font-size:11px;font-weight:700;">
            NOTE :: * "P (Double)" INDICATES DOUBLE DUTIES ON SUNDAYS / GAZETTED HOLIDAYS *
          </div>
          <div style="display:flex;justify-content:space-between;align-items:flex-end;margin-top:64px;font-size:14px;font-weight:700;line-height:1.5;">
            <div>${esc(p.name)}<br>${esc(signTitle)}<br>Centre No. ${esc(centreCode)}</div>
            <div style="text-align:right;">Supdt. In Chief</div>
          </div>
        </div>
      `).join("");
    }

    if (mode === "SEATING") {
      const sb = bundle.seatingBill;
      const typistName = (container.querySelector("#billTypist").value || "Centre Clerk").trim();
      return `
        <div class="bill-sheet bill-print-sheet" style="font-family:'Times New Roman',Times,serif;color:#000;padding:18px 20px;border:1.5px solid #000;">
          <h4 style="text-align:center;margin:0;font-size:18px;font-weight:700;">OFFICE OF THE PRINCIPAL ${esc(college)}</h4>
          <div style="text-align:center;font-size:15px;font-weight:700;text-decoration:underline;margin:4px 0 8px 0;">Seating Plan Remuneration Bill</div>
          <p style="text-align:center;font-weight:700;font-size:13px;margin:0 0 12px 0;line-height:1.5;">
            Remuneration Bill in respect of <u>${esc(typistName)}</u> (${esc(college)}) for performing the duty on A/c of Seating Plan typing expenses during the Examination held from <b>${esc(fDisp)}</b> to <b>${esc(tDisp)}</b> at Centre No. <b>${esc(centreCode)}</b>.
          </p>
          <table style="width:100%;border-collapse:collapse;font-size:12px;text-align:center;">
            <thead>
              <tr style="background:#f0f0f0;font-weight:700;">
                <th rowspan="3" style="border:1.5px solid #000;padding:4px;width:14%;">Date</th>
                <th colspan="5" style="border:1.5px solid #000;padding:4px;">Session</th>
                <th rowspan="3" style="border:1.5px solid #000;padding:4px;width:14%;">Total Amount</th>
              </tr>
              <tr style="background:#f8f9fa;font-weight:700;">
                <th rowspan="2" style="border:1.5px solid #000;padding:4px;width:32%;">Rate</th>
                <th colspan="2" style="border:1.5px solid #000;padding:4px;">Strength</th>
                <th colspan="2" style="border:1.5px solid #000;padding:4px;">Amount</th>
              </tr>
              <tr style="background:#f8f9fa;font-weight:700;">
                <th style="border:1.5px solid #000;padding:3px;">Morning</th>
                <th style="border:1.5px solid #000;padding:3px;">Evening</th>
                <th style="border:1.5px solid #000;padding:3px;">Morning</th>
                <th style="border:1.5px solid #000;padding:3px;">Evening</th>
              </tr>
            </thead>
            <tbody>
              ${sb.rows.map((r, i) => `
                <tr>
                  <td style="border:1.5px solid #000;padding:4px;font-weight:700;">${esc(fmtDate(r.date))}</td>
                  ${i === 0 ? `<td rowspan="${sb.rows.length}" style="border:1.5px solid #000;padding:6px;font-weight:700;vertical-align:middle;">Typing of Seating Plan: Up to 200 Candidates ₹30/- per session and Above 200 Candidates ₹50/- per session</td>` : ""}
                  <td style="border:1.5px solid #000;padding:4px;">${r.mStr}</td>
                  <td style="border:1.5px solid #000;padding:4px;">${r.eStr}</td>
                  <td style="border:1.5px solid #000;padding:4px;">${r.mAmt}</td>
                  <td style="border:1.5px solid #000;padding:4px;">${r.eAmt}</td>
                  <td style="border:1.5px solid #000;padding:4px;font-weight:700;">${r.total}</td>
                </tr>
              `).join("")}
              <tr style="background:#e9ecef;font-weight:700;font-size:13px;">
                <td colspan="6" style="border:1.5px solid #000;padding:5px;text-align:right;">Total:</td>
                <td style="border:1.5px solid #000;padding:5px;">₹${sb.grandTotal}/-</td>
              </tr>
            </tbody>
          </table>
          <div style="margin-top:10px;font-size:13px;font-weight:700;">
            In Words: Rs. ${esc(sb.grandTotalWords)}
          </div>
          <div style="display:flex;justify-content:flex-end;margin-top:54px;font-size:14px;font-weight:700;">
            <div style="text-align:center;">Principal<br>${esc(college)}</div>
          </div>
        </div>
      `;
    }

    if (mode === "BEN") {
      const b = bundle.beneficiary;
      return `
        <div class="bill-sheet bill-print-sheet" style="font-family:'Times New Roman',Times,serif;color:#000;padding:18px 20px;border:1.5px solid #000;">
          <h4 style="text-align:center;margin:0;font-size:18px;font-weight:700;">Office of the Principal, ${esc(college)}</h4>
          <div style="display:flex;justify-content:space-between;font-size:14px;font-weight:700;margin:10px 0;">
            <span>Centre Code :-${esc(centreCode)}</span>
            <span>Exam :- ${esc(fDisp)} to ${esc(tDisp)}</span>
          </div>
          <table style="width:100%;border-collapse:collapse;font-size:13px;text-align:center;">
            <thead>
              <tr style="background:#f0f0f0;font-weight:700;">
                <th style="border:1.5px solid #000;padding:5px;width:9%;">Sr. No</th>
                <th style="border:1.5px solid #000;padding:5px;width:30%;">Name</th>
                <th style="border:1.5px solid #000;padding:5px;width:23%;">Designation</th>
                <th style="border:1.5px solid #000;padding:5px;width:16%;">Amount</th>
                <th style="border:1.5px solid #000;padding:5px;width:22%;">Beneficiary ID</th>
              </tr>
            </thead>
            <tbody>
              ${b.rows.map((r, i) => `
                <tr>
                  <td style="border:1.5px solid #000;padding:4px;">${i + 1}</td>
                  <td style="border:1.5px solid #000;padding:4px;text-align:left;font-weight:700;">${esc(r.name)}</td>
                  <td style="border:1.5px solid #000;padding:4px;text-align:left;">${esc(r.desig)}</td>
                  <td style="border:1.5px solid #000;padding:4px;text-align:right;font-weight:700;">${r.amount}/-</td>
                  <td style="border:1.5px solid #000;padding:4px;font-weight:700;">${esc(r.ben || "")}</td>
                </tr>
              `).join("")}
              <tr style="background:#e9ecef;font-weight:700;font-size:14px;">
                <td colspan="3" style="border:1.5px solid #000;padding:5px;">Total</td>
                <td style="border:1.5px solid #000;padding:5px;text-align:right;">${b.grandTotal}/-</td>
                <td style="border:1.5px solid #000;padding:5px;"></td>
              </tr>
            </tbody>
          </table>
          <div style="text-align:right;margin-top:54px;font-size:14px;font-weight:700;">
            Principal<br>${esc(college)}
          </div>
        </div>
      `;
    }

    const dates = bundle.dates;
    const rows = bundle.category2.rows;
    if (!rows.length) return `<div class="err">Category 2 mein koi record nahi mila.</div>`;

    const dateHeadersHtml = dates.map((dt) =>
      `<th style="border:1px solid #000;padding:2px;font-size:10px;writing-mode:vertical-rl;transform:rotate(180deg);height:54px;">${esc(fmtShort(dt))}</th>`
    ).join("");
    const mStrengthCells = dates.map((dt) =>
      `<td style="border:1px solid #000;font-size:10px;font-weight:700;padding:2px;">${bundle.strengthMap[`${dt}||Morning`] || ""}</td>`
    ).join("");
    const eStrengthCells = dates.map((dt) =>
      `<td style="border:1px solid #000;font-size:10px;font-weight:700;padding:2px;">${bundle.strengthMap[`${dt}||Evening`] || ""}</td>`
    ).join("");

    return `
      <div class="bill-sheet bill-print-sheet" style="font-family:'Times New Roman',Times,serif;color:#000;font-size:11px;padding:12px 14px;border:1.5px solid #000;">
        <div style="text-align:center;font-weight:700;font-size:16px;">MAHARSHI DAYANAND UNIVERSITY ROHTAK</div>
        <div style="font-size:11px;line-height:1.45;margin:4px 0 6px 0;">
          <div>Entered in the Bill Register on Page ............................................ &nbsp;&nbsp;&nbsp;&nbsp; Voucher No. ............................................</div>
          <div style="font-weight:700;">
            Bill for the Deputy/Assistant Superintendent and Clerk for <u>${esc(title)} (${esc(fDisp)} to ${esc(tDisp)})</u> Examination held at <u>${esc(college)}</u> Centre <u>${esc(centreCode)}</u>
          </div>
          <div>Dated ................................................................................................................</div>
        </div>
        <table style="width:100%;border-collapse:collapse;text-align:center;font-size:10.5px;">
          <thead>
            <tr style="background:#f0f0f0;font-weight:700;">
              <th rowspan="2" style="border:1px solid #000;padding:2px;">Sr.</th>
              <th rowspan="2" style="border:1px solid #000;padding:2px;min-width:125px;">Name of Dy./Asstt. Supdt. &amp; Staff</th>
              <th rowspan="2" style="border:1px solid #000;padding:2px;min-width:82px;">Designation</th>
              <th rowspan="2" style="border:1px solid #000;padding:2px;">Session</th>
              <th rowspan="2" style="border:1px solid #000;padding:2px;">Open</th>
              <th colspan="${dates.length}" style="border:1px solid #000;padding:2px;">Date of Examination</th>
              <th rowspan="2" style="border:1px solid #000;padding:2px;">Close</th>
              <th rowspan="2" style="border:1px solid #000;padding:2px;">Single</th>
              <th rowspan="2" style="border:1px solid #000;padding:2px;">Double</th>
              <th rowspan="2" style="border:1px solid #000;padding:2px;">Session Total</th>
              <th rowspan="2" style="border:1px solid #000;padding:2px;">M+E Duty</th>
              <th rowspan="2" style="border:1px solid #000;padding:2px;">Rate</th>
              <th rowspan="2" style="border:1px solid #000;padding:2px;">Local Conv. (₹50/d)</th>
              <th rowspan="2" style="border:1px solid #000;padding:2px;">Net Amt. Payable</th>
            </tr>
            <tr style="background:#f8f9fa;">
              ${dateHeadersHtml}
            </tr>
            <tr style="background:#eef6ff;">
              <th colspan="3" style="border:1px solid #000;text-align:right;padding-right:5px;font-size:10px;">Morning Strength:</th>
              <th style="border:1px solid #000;font-size:10px;">Morning</th>
              <th style="border:1px solid #000;"></th>
              ${mStrengthCells}
              <th colspan="8" style="border:1px solid #000;"></th>
            </tr>
            <tr style="background:#eef6ff;">
              <th colspan="3" style="border:1px solid #000;text-align:right;padding-right:5px;font-size:10px;">Evening Strength:</th>
              <th style="border:1px solid #000;font-size:10px;">Evening</th>
              <th style="border:1px solid #000;"></th>
              ${eStrengthCells}
              <th colspan="8" style="border:1px solid #000;"></th>
            </tr>
          </thead>
          <tbody>
            ${rows.map((r) => `
              <tr>
                <td rowspan="2" style="border:1px solid #000;font-weight:700;">${r.srNo}</td>
                <td rowspan="2" style="border:1px solid #000;text-align:left;padding:2px 4px;font-weight:700;">${esc(r.name)}</td>
                <td rowspan="2" style="border:1px solid #000;font-weight:700;">${esc(r.role)}</td>
                <td style="border:1px solid #000;font-size:10px;">Morning</td>
                <td style="border:1px solid #000;"></td>
                ${dates.map((d) => {
                  const mk = r.morning[d];
                  if (!mk || !mk.present) return `<td style="border:1px solid #000;"></td>`;
                  return `<td style="border:1px solid #000;font-weight:${mk.isDouble ? "900" : "600"};background:${mk.isDouble ? "#ffe69c" : "transparent"};">${mk.isDouble ? "P*" : "P"}</td>`;
                }).join("")}
                <td style="border:1px solid #000;"></td>
                <td style="border:1px solid #000;">${r.mSingle}</td>
                <td style="border:1px solid #000;">${r.mDouble}</td>
                <td style="border:1px solid #000;font-weight:700;">${r.mGrand}</td>
                <td rowspan="2" style="border:1px solid #000;font-weight:700;font-size:12px;">${r.totalDuties}</td>
                <td rowspan="2" style="border:1px solid #000;">${r.rate}</td>
                <td rowspan="2" style="border:1px solid #000;">${r.conv}</td>
                <td rowspan="2" style="border:1px solid #000;font-weight:700;font-size:12px;">${r.netPayable}</td>
              </tr>
              <tr>
                <td style="border:1px solid #000;font-size:10px;">Evening</td>
                <td style="border:1px solid #000;font-weight:700;">${r.hasOpen ? "P" : ""}</td>
                ${dates.map((d) => {
                  const mk = r.evening[d];
                  if (!mk || !mk.present) return `<td style="border:1px solid #000;"></td>`;
                  return `<td style="border:1px solid #000;font-weight:${mk.isDouble ? "900" : "600"};background:${mk.isDouble ? "#ffe69c" : "transparent"};">${mk.isDouble ? "P*" : "P"}</td>`;
                }).join("")}
                <td style="border:1px solid #000;font-weight:700;">${r.hasClose ? "P" : ""}</td>
                <td style="border:1px solid #000;">${r.eSingle}</td>
                <td style="border:1px solid #000;">${r.eDouble}</td>
                <td style="border:1px solid #000;font-weight:700;">${r.eGrand}</td>
              </tr>
            `).join("")}
            <tr style="background:#e9ecef;font-weight:700;font-size:11.5px;">
              <td colspan="${dates.length + 11}" style="border:1.5px solid #000;text-align:left;padding:4px 8px;">
                Total Rs. ${esc(bundle.category2.grandTotalWords)}
              </td>
              <td style="border:1.5px solid #000;">TOTAL</td>
              <td style="border:1.5px solid #000;font-size:12.5px;">₹${bundle.category2.grandTotal}</td>
            </tr>
          </tbody>
        </table>
        <div style="margin-top:8px;font-size:10px;line-height:1.35;">
          <div style="font-weight:700;">NOTE :: * "P*" INDICATES DOUBLE DUTIES ON SUNDAYS / GAZETTED HOLIDAYS / VACATIONS *</div>
          <div>Certified that the persons named in the bill were actually engaged in assisting me during the days noted against the name of each individual, that they worked to my entire satisfaction and that expenditure charged in this bill could not in the interest of the M.D.University Rohtak be avoided.</div>
          <div><b>N.B. (1)</b> Full address of each person should be given to ensure speedy payment. &nbsp; <b>(2)</b> Claim of Asstt. Supdt. employed for Practical Exam should not be included in this bill. &nbsp; <b>(3)</b> Attendance for afternoon papers is shown below morning papers. &nbsp; <b>(4)</b> Sanction for extra Asstt. Supdt./Clerk or appointment of substitutes should be appended. &nbsp; <b>(5)</b> Attendance marked as 'P'.</div>
        </div>
        <div style="display:flex;justify-content:space-between;margin-top:16px;padding-top:6px;font-size:11px;line-height:1.55;">
          <div>
            <div>Budget provision exists or not ............................................</div>
            <div>Pay Rupees (in words &amp; figures) ........................................</div>
            <div>Budget Head .......................................................................</div>
            <div>Examined &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; Assistant Account &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; Dated ....................</div>
          </div>
          <div style="text-align:right;font-weight:700;">
            <div>Superintendent .................................................... Centre</div>
            <div>............................................................ Examination</div>
            <div>Address on which correspondence should be made:</div>
            <div>${esc(college)} (Centre ${esc(centreCode)})</div>
          </div>
        </div>
      </div>
    `;
  }

  function exportExcel(bundle) {
    if (typeof window.XLSX === "undefined" || !bundle) return;
    const XLSX = window.XLSX;
    const wb = XLSX.utils.book_new();
    const college = (prof.collegeName || "GOVT. COLLEGE SAMPLA").toUpperCase();
    const title = (container.querySelector("#billTitle").value || "UG/PG").trim();
    const fDisp = fmtDate(bundle.fromDate);
    const tDisp = fmtDate(bundle.toDate);
    const dates = bundle.dates || [];
    const totalCols = 5 + dates.length + 8;

    const aoa = [];
    const merges = [];

    const padRow = (arr) => {
      const out = arr.slice();
      while (out.length < totalCols) out.push("");
      return out;
    };

    // Header rows matching PDF bill
    aoa.push(padRow(["MAHARSHI DAYANAND UNIVERSITY ROHTAK"]));
    merges.push({ s: { r: 0, c: 0 }, e: { r: 0, c: totalCols - 1 } });

    aoa.push(padRow([`Entered in the Bill Register on Page ....................          Voucher No. ....................`]));
    merges.push({ s: { r: 1, c: 0 }, e: { r: 1, c: totalCols - 1 } });

    aoa.push(padRow([`Bill for the Deputy/Assistant Superintendent and Clerk for ${title} (${fDisp} to ${tDisp}) Examination held at ${college} Centre ${centreCode}`]));
    merges.push({ s: { r: 2, c: 0 }, e: { r: 2, c: totalCols - 1 } });

    aoa.push(padRow(["Dated ................................................................................................................"]));
    merges.push({ s: { r: 3, c: 0 }, e: { r: 3, c: totalCols - 1 } });

    // Table header row 1 & 2 (r=4, r=5)
    const hdr1 = [
      "Sr.",
      "Name of Dy./Asstt. Supdt. & Staff",
      "Designation",
      "Session",
      "Open",
      "Date of Examination",
      ...Array(Math.max(0, dates.length - 1)).fill(""),
      "Close",
      "Single",
      "Double",
      "Session Total",
      "M+E Duty",
      "Rate",
      "Local Conv. (₹50/d)",
      "Net Amt. Payable"
    ];
    const hdr2 = [
      "", "", "", "", "",
      ...dates.map((dt) => fmtShort(dt)),
      "", "", "", "", "", "", "", ""
    ];
    aoa.push(hdr1, hdr2);

    [0, 1, 2, 3, 4, 5 + dates.length, 6 + dates.length, 7 + dates.length, 8 + dates.length, 9 + dates.length, 10 + dates.length, 11 + dates.length, 12 + dates.length].forEach((c) => {
      merges.push({ s: { r: 4, c }, e: { r: 5, c } });
    });
    if (dates.length > 1) {
      merges.push({ s: { r: 4, c: 5 }, e: { r: 4, c: 5 + dates.length - 1 } });
    }

    // Strength rows (r=6, r=7)
    const mStrRow = padRow([
      "Morning Strength:", "", "", "Morning", "",
      ...dates.map((dt) => bundle.strengthMap[`${dt}||Morning`] || "")
    ]);
    const eStrRow = padRow([
      "Evening Strength:", "", "", "Evening", "",
      ...dates.map((dt) => bundle.strengthMap[`${dt}||Evening`] || "")
    ]);
    aoa.push(mStrRow, eStrRow);
    merges.push({ s: { r: 6, c: 0 }, e: { r: 6, c: 2 } });
    merges.push({ s: { r: 7, c: 0 }, e: { r: 7, c: 2 } });

    // Staff matrix rows (2 rows per staff: Morning & Evening)
    bundle.category2.rows.forEach((r) => {
      const rIdx = aoa.length;
      const mRow = [
        r.srNo,
        r.name,
        r.role,
        "Morning",
        "",
        ...dates.map((d) => {
          const mk = r.morning[d];
          if (!mk || !mk.present) return "";
          return mk.isDouble ? "P*" : "P";
        }),
        "",
        r.mSingle,
        r.mDouble,
        r.mGrand,
        r.totalDuties,
        r.rate,
        r.conv,
        r.netPayable
      ];
      const eRow = [
        "", "", "",
        "Evening",
        r.hasOpen ? "P" : "",
        ...dates.map((d) => {
          const mk = r.evening[d];
          if (!mk || !mk.present) return "";
          return mk.isDouble ? "P*" : "P";
        }),
        r.hasClose ? "P" : "",
        r.eSingle,
        r.eDouble,
        r.eGrand,
        "", "", "", ""
      ];
      aoa.push(mRow, eRow);

      [0, 1, 2, 9 + dates.length, 10 + dates.length, 11 + dates.length, 12 + dates.length].forEach((c) => {
        merges.push({ s: { r: rIdx, c }, e: { r: rIdx + 1, c } });
      });
    });

    // Total row
    const totIdx = aoa.length;
    const totRow = padRow([`Total Rs. ${bundle.category2.grandTotalWords}`]);
    totRow[totalCols - 2] = "TOTAL";
    totRow[totalCols - 1] = bundle.category2.grandTotal;
    aoa.push(totRow);
    merges.push({ s: { r: totIdx, c: 0 }, e: { r: totIdx, c: totalCols - 3 } });

    // Footer notes matching PDF
    aoa.push(padRow([`NOTE :: * "P*" INDICATES DOUBLE DUTIES ON SUNDAYS / GAZETTED HOLIDAYS / VACATIONS *`]));
    merges.push({ s: { r: totIdx + 1, c: 0 }, e: { r: totIdx + 1, c: totalCols - 1 } });
    aoa.push(padRow(["Certified that the persons named in the bill were actually engaged in assisting me during the days noted against the name of each individual, that they worked to my entire satisfaction and that expenditure charged in this bill could not in the interest of the M.D.University Rohtak be avoided."]));
    merges.push({ s: { r: totIdx + 2, c: 0 }, e: { r: totIdx + 2, c: totalCols - 1 } });
    aoa.push(padRow(["N.B. (1) Full address of each person should be given to ensure speedy payment. (2) Claim of Asstt. Supdt. employed for Practical Exam should not be included in this bill. (3) Attendance for afternoon papers is shown below morning papers. (4) Sanction for extra Asstt. Supdt./Clerk or appointment of substitutes should be appended. (5) Attendance marked as 'P'."]));
    merges.push({ s: { r: totIdx + 3, c: 0 }, e: { r: totIdx + 3, c: totalCols - 1 } });
    aoa.push(padRow([""]));
    aoa.push(padRow([`Budget provision exists or not ....................`, ...Array(totalCols - 2).fill(""), `Superintendent .................... Centre`]));
    aoa.push(padRow([`Pay Rupees (in words & figures) ....................`, ...Array(totalCols - 2).fill(""), `${college} (Centre ${centreCode})`]));

    const wsC2 = XLSX.utils.aoa_to_sheet(aoa);
    wsC2["!merges"] = merges;
    wsC2["!cols"] = [
      { wch: 6 },   // Sr.
      { wch: 24 },  // Name
      { wch: 15 },  // Designation
      { wch: 9 },   // Session
      { wch: 6 },   // Open
      ...dates.map(() => ({ wch: 7 })),
      { wch: 6 },   // Close
      { wch: 7 },   // Single
      { wch: 7 },   // Double
      { wch: 9 },   // Session Total
      { wch: 9 },   // M+E Duty
      { wch: 7 },   // Rate
      { wch: 11 },  // Conv
      { wch: 12 }   // Net Payable
    ];
    XLSX.utils.book_append_sheet(wb, wsC2, "Consolidated_Bill");

    const ben = [["Sr.", "Name", "Designation", "Amount", "Beneficiary ID"],
      ...bundle.beneficiary.rows.map((r, i) => [i + 1, r.name, r.desig, r.amount, r.ben])];
    const wsBen = XLSX.utils.aoa_to_sheet(ben);
    wsBen["!cols"] = [{ wch: 6 }, { wch: 26 }, { wch: 18 }, { wch: 12 }, { wch: 18 }];
    XLSX.utils.book_append_sheet(wb, wsBen, "Beneficiary_Summary");

    XLSX.writeFile(wb, `MDU_Bills_${bundle.fromDate}_to_${bundle.toDate}.xlsx`);
  }

  fromEl.addEventListener("change", saveRangeLocal);
  toEl.addEventListener("change", saveRangeLocal);
  container.querySelector("#billLoadDatesBtn").addEventListener("click", loadDates);

  container.querySelectorAll(".bill-gen").forEach((btn) => btn.addEventListener("click", async () => {
    saveRangeLocal();
    const mode = btn.dataset.m;
    const fDate = normDateISO(fromEl.value) || "2026-12-11";
    const tDate = normDateISO(toEl.value) || "2026-12-31";
    const { records, staffList, answerStrength, benExact, benLoose } = await readCentreDutyAndStaff();
    const bundle = buildBundle(records, staffList, answerStrength, fDate, tDate, benExact, benLoose);
    if (!bundle) return setErr(`Selected range mein koi duty record nahi mila (Total RTDB duty rows read: ${records.length}).`);
    setErr("");
    lastBundle = bundle;
    printOrient = mode === "CAT2" || mode === "EXCEL_ALL" ? "landscape" : "portrait";
    container.querySelector("#billPreviewCard").classList.remove("hidden");
    container.querySelector("#billPreviewTitle").textContent = `Bill Preview (${mode})`;
    container.querySelector("#billPreviewArea").innerHTML = renderBillHtml(bundle, mode === "EXCEL_ALL" ? "CAT2" : mode);
    if (mode === "EXCEL_ALL") exportExcel(bundle);
  }));

  container.querySelector("#billExcelBtn").addEventListener("click", () => lastBundle && exportExcel(lastBundle));

  container.querySelector("#billPrintBtn").addEventListener("click", () => {
    const html = container.querySelector("#billPreviewArea").innerHTML;
    if (!html) return;
    const w = window.open("", "_blank");
    w.document.write(`<!DOCTYPE html><html><head><title>MDU Bill</title><style>
      @page{size:A4 ${printOrient};margin:7mm;}
      body{font-family:"Times New Roman",Times,serif;color:#000;background:#fff;margin:0;padding:0;-webkit-print-color-adjust:exact !important;print-color-adjust:exact !important;}
      .bill-print-sheet{page-break-after:always;break-after:page;border:1.5px solid #000;}
      .bill-print-sheet:last-child{page-break-after:auto;break-after:auto;}
      table,th,td{border-color:#000 !important;}
    </style></head><body>${html}<script>setTimeout(()=>window.print(),350)<\/script></body></html>`);
    w.document.close();
  });

  container.querySelector("#billLockBtn").addEventListener("click", async () => {
    const nextLocked = !isLocked;
    const fk = `${lockDate}_${lockShift.toLowerCase()}`;
    await set(ref(rtdb, `centers/${centreCode}/locks/${fk}/billing`), {
      locked: nextLocked,
      updatedBy: userKey,
      updatedAt: new Date().toISOString()
    });
    isLocked = nextLocked;
    container.querySelector("#billLockBadge").textContent = isLocked ? "Locked" : "Unlocked";
    container.querySelector("#billLockBtn").textContent = isLocked ? "Unlock Module" : "Lock Module";
    setOk(isLocked ? "Billing locked." : "Billing unlocked.");
  });

  restoreRangeLocal();
  readCentreDutyAndStaff().catch(() => {});

  return () => {};
}

export const mountBillingBoard = mountBillingModule;
export const mountBillingStudio = mountBillingModule;
export default mountBillingModule;
