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
  if (typeof val === "number" && val > 20000 && val < 100000) {
    const d = new Date(Math.round((val - 25569) * 86400 * 1000));
    return d.toISOString().slice(0, 10);
  }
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

function parseFrameKey(key) {
  const s = String(key || "").trim();
  const m1 = s.match(/^(\d{4}[-/]\d{2}[-/]\d{2})[_\s|]+(morning|evening|m|e)$/i);
  if (m1) return { date: normDateISO(m1[1]), shift: normShift(m1[2]) };
  const m2 = s.match(/^(\d{2}[-/]\d{2}[-/]\d{4})[_\s|]+(morning|evening|m|e)$/i);
  if (m2) return { date: normDateISO(m2[1]), shift: normShift(m2[2]) };
  return { date: "", shift: "Morning" };
}

function flattenDutyRecords(rawDuty, targetUser) {
  const out = [];
  if (!rawDuty || typeof rawDuty !== "object") return out;
  const tUser = normUser(targetUser);

  const pushEntry = (dt, sh, strength, name, val, rowUser = "") => {
    const cleanDate = normDateISO(dt);
    const cleanShift = normShift(sh);
    const cleanName = String(name || "").replace(/\s+/g, " ").trim();
    const u = normUser(rowUser || (typeof val === "object" && val ? (val.username ?? val.Username ?? "") : ""));
    if (u && tUser && u !== "undefined" && u !== tUser) return;
    if (!cleanDate || !cleanName) return;
    const obj = typeof val === "object" && val !== null ? val : { room: String(val || "") };
    out.push({
      date: cleanDate,
      shift: cleanShift,
      strength: Number(strength ?? obj.shiftStrength ?? obj.ShiftStrength ?? 0) || 0,
      name: cleanName,
      room: String(obj.room ?? obj.RoomAssigned ?? obj.Room ?? "").trim(),
      role: String(obj.role ?? obj.EffectiveRole ?? obj.Role ?? obj.baseDesig ?? obj.designation ?? "Assistant").trim(),
      baseDesig: String(obj.baseDesig ?? obj.BaseDesignation ?? obj.designation ?? obj.role ?? "Assistant").trim()
    });
  };

  const visitNode = (key, node, inheritedDate = "", inheritedShift = "Morning", inheritedUser = "") => {
    if (!node || typeof node !== "object") return;

    const kp = parseFrameKey(key);
    const dt = normDateISO(node.date ?? node.Date ?? node.examDate ?? kp.date ?? inheritedDate);
    const sh = normShift(node.shift ?? node.Shift ?? kp.shift ?? inheritedShift);
    const u = String(node.username ?? node.Username ?? inheritedUser ?? "");
    const strength = Number(node.shiftStrength ?? node.ShiftStrength ?? 0) || 0;

    const mapObj =
      node.assignments ||
      node.dutyAssignments ||
      node.staffMap ||
      node.duties ||
      node.records ||
      node.rows ||
      node.entries ||
      node.items;

    if (mapObj && typeof mapObj === "object") {
      if (Array.isArray(mapObj)) {
        mapObj.forEach((item) => {
          if (!item || typeof item !== "object") return;
          const n = item.name ?? item.StaffName ?? item.staffName ?? item["Staff Name"];
          pushEntry(
            item.date ?? item.Date ?? dt,
            item.shift ?? item.Shift ?? sh,
            item.shiftStrength ?? strength,
            n,
            item,
            item.username ?? item.Username ?? u
          );
        });
      } else {
        Object.entries(mapObj).forEach(([name, val]) => pushEntry(dt, sh, strength, name, val, u));
      }
      return;
    }

    if (Array.isArray(node)) {
      node.forEach((item) => visitNode("", item, dt, sh, u));
      return;
    }

    const rowName = node.StaffName ?? node.staffName ?? node["Staff Name"];
    if (rowName) {
      pushEntry(dt, sh, strength, rowName, node, u);
      return;
    }

    Object.entries(node).forEach(([childKey, childVal]) => {
      if (!childVal || typeof childVal !== "object") return;
      if (
        childVal.room !== undefined ||
        childVal.RoomAssigned !== undefined ||
        childVal.role !== undefined ||
        childVal.EffectiveRole !== undefined
      ) {
        if (dt) pushEntry(dt, sh, strength, childVal.name || childKey, childVal, u);
      } else {
        visitNode(childKey, childVal, dt, sh, u);
      }
    });
  };

  Object.entries(rawDuty).forEach(([k, v]) => visitNode(k, v));
  return out;
}

export function mountBillingModule(container, ctx = {}) {
  const prof = window.mduPortal?.getProfile?.() || {};
  const centreCode = String(ctx.centreCode || prof.centreCode || "819").trim();
  const userKey = normUser(ctx.username || prof.username || "pawan");
  const activeDate = normDateISO(ctx.frame?.date) || new Date().toISOString().slice(0, 10);
  const activeShift = normShift(ctx.frame?.shift || "Morning");

  let isLocked = false;
  let lastLocksRaw = null;
  let lastBundle = null;
  let printOrient = "landscape";

  container.innerHTML = `
    <style>
      .bill-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; margin: 10px 0; }
      .bill-sheet { background: #fff; color: #000; border: 1.5px solid #000; padding: 14px 18px; font-family: "Times New Roman", serif; margin-bottom: 14px; }
      .bill-sheet table { width: 100%; border-collapse: collapse; font-size: 11.5px; text-align: center; }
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

  async function readCentreDutyAndStaff() {
    const dutyPaths = [
      `centers/${centreCode}/dutyPlans`,
      `centers/${centreCode}/Duty_State_Store`,
      `centers/${centreCode}/duty_state_store`,
      `centers/${centreCode}/duty`,
      `centers/${centreCode}/duties`,
      `centers/${centreCode}/dutyRoster`,
      `centers/${centreCode}/duty_roster`,
      `centers/${centreCode}/frames`,
      `users/${userKey}/dutyPlans`,
      `users/${userKey}/Duty_State_Store`,
      `dutyPlans`,
      `Duty_State_Store`
    ];
    const [dutySnaps, p3, p4, p5, locksSnap] = await Promise.all([
      Promise.all(dutyPaths.map((p) => get(ref(rtdb, p)).catch(() => null))),
      get(ref(rtdb, `centers/${centreCode}/staff`)).catch(() => null),
      get(ref(rtdb, `centers/${centreCode}/staffMaster`)).catch(() => null),
      get(ref(rtdb, `users/${userKey}/staff`)).catch(() => null),
      get(ref(rtdb, `centers/${centreCode}/locks`)).catch(() => null)
    ]);

    if (locksSnap?.exists()) {
      lastLocksRaw = locksSnap.val();
      isLocked = extractBillingLock(lastLocksRaw, activeDate, activeShift);
      container.querySelector("#billLockBadge").textContent = isLocked ? "Locked" : "Unlocked";
      container.querySelector("#billLockBtn").textContent = isLocked ? "Unlock Module" : "Lock Module";
    }

    const mergedDuty = {};
    const foundPaths = [];
    dutySnaps.forEach((snap, idx) => {
      if (!snap?.exists()) return;
      const val = snap.val();
      if (val && typeof val === "object") {
        foundPaths.push(dutyPaths[idx]);
        mergedDuty[`path_${idx}`] = val.duty || val.dutyPlans || val;
      }
    });

    let records = flattenDutyRecords(mergedDuty, userKey);
    if (!records.length && Object.keys(mergedDuty).length) {
      records = flattenDutyRecords(mergedDuty, "");
    }

    const staffRaw = {
      ...(p5?.exists() ? p5.val() : {}),
      ...(p4?.exists() ? p4.val() : {}),
      ...(p3?.exists() ? p3.val() : {})
    };
    const staffList = Object.values(staffRaw || {})
      .filter((s) => s && (s.name || s.Name))
      .map((s) => ({
        name: String(s.name ?? s.Name).replace(/\s+/g, " ").trim(),
        designation: String(s.designation ?? s.Designation ?? "Assistant").trim(),
        beneficiaryId: String(s.beneficiaryId ?? s.BeneficiaryId ?? s.benId ?? "").trim().toUpperCase()
      }));

    return { records, staffList, foundPaths };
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

  async function loadDates() {
    const fDate = normDateISO(container.querySelector("#billFrom").value);
    const tDate = normDateISO(container.querySelector("#billTo").value);
    if (!fDate || !tDate || fDate > tDate) return setErr("Valid From aur To date select karein.");

    const { records, staffList, foundPaths } = await readCentreDutyAndStaff();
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
      const pathHint = foundPaths.length ? `Found nodes: ${foundPaths.join(", ")}` : "No duty nodes found in RTDB.";
      return setErr(`Is date range mein koi saved duty nahi mili (Total RTDB duty rows read: ${records.length}). ${pathHint}`);
    }
    setErr("");
    box.classList.remove("hidden");
    container.querySelector("#billDaysBadge").textContent = `${dates.length} Saved Exam Days`;
    container.querySelector("#billDatesGrid").innerHTML = dates.map((dt) => {
      const sun = isSunday(dt);
      return `
        <div class="subbox" style="padding:6px 8px;">
          <b>${esc(fmtDate(dt))}</b> ${sun ? '<span class="badge badge-ov">Sun</span>' : ""}
          <label class="small"><input type="checkbox" class="b-td" value="${dt}" ${sun ? "checked" : ""} /> Teach Double</label>
          <label class="small"><input type="checkbox" class="b-ntd" value="${dt}" ${sun ? "checked" : ""} /> Non-Teach Double</label>
        </div>
      `;
    }).join("");
  }

  function buildBundle(records, staffList, fDate, tDate) {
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
    const strengthMap = {};
    const cat1 = {}, cat3 = {}, cat2 = {}, convClaimed = {};

    filtered.forEach((r) => {
      const k = `${r.date}||${r.shift}`;
      strengthMap[k] = Math.max(strengthMap[k] || 0, r.strength || 0);
      const low = r.role.toLowerCase();
      const td = teachSet.has(r.date);
      const ntd = nonTeachSet.has(r.date);

      if (low.includes("supdt.-in-chief") || low.includes("chief superintendent")) {
        cat1[r.name] = cat1[r.name] || { name: r.name, role: "Supdt.-in-Chief", rate: 250, byDate: {} };
        cat1[r.name].byDate[r.date] = cat1[r.name].byDate[r.date] || {};
        cat1[r.name].byDate[r.date][r.shift.toLowerCase()] = { isDouble: td };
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

    const benMap = new Map(staffList.map((s) => [normName(s.name), s.beneficiaryId]));
    const cat1List = packCat(cat1), cat3List = packCat(cat3);
    const benRows = [
      ...cat1List.map((p) => ({ name: p.name, desig: "Supdt in Centre", amount: p.amount, ben: benMap.get(normName(p.name)) || "" })),
      ...cat2Rows.map((r) => ({ name: r.name, desig: r.role, amount: r.netPayable, ben: benMap.get(normName(r.name)) || "" })),
      ...cat3List.map((p) => ({ name: p.name, desig: "Clerk-in-Chief", amount: p.amount, ben: benMap.get(normName(p.name)) || "" }))
    ];
    if (seatingTotal > 0) {
      const typist = (container.querySelector("#billTypist").value || "Seating Plan").trim();
      benRows.push({ name: typist, desig: "Seating Plan", amount: seatingTotal, ben: benMap.get(normName(typist)) || "" });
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

    if (mode === "CAT1" || mode === "CAT3") {
      const list = mode === "CAT1" ? bundle.category1 : bundle.category3;
      if (!list.length) return `<div class="err">Is range mein koi record nahi mila.</div>`;
      return list.map((p) => `
        <div class="bill-sheet">
          <h4 style="text-align:center;margin:0;">OFFICE OF THE PRINCIPAL ${esc(college)}</h4>
          <p style="text-align:center;font-weight:700;">Bill for <u>${esc(p.name)}</u> (${esc(p.role)}) | ${esc(fmtDate(bundle.fromDate))} to ${esc(fmtDate(bundle.toDate))} | Centre ${esc(centreCode)}</p>
          <table><thead><tr><th>Sr.</th><th>Date</th><th>Morning</th><th>Evening</th><th>Centres</th></tr></thead><tbody>
            ${p.rows.map((r, i) => `<tr><td>${i + 1}</td><td>${esc(fmtDate(r.date))}</td><td>${r.morning ? (r.morning.isDouble ? "P (Double)" : "P") : ""}</td><td>${r.evening ? (r.evening.isDouble ? "P (Double)" : "P") : ""}</td><td>${i === 0 ? "1" : ""}</td></tr>`).join("")}
            <tr><td colspan="2"><b>Total</b></td><td colspan="2"><b>Single: ${p.singleDuties} + Double: ${p.doubleDuties}</b></td><td><b>Total: ${p.totalDuties}</b></td></tr>
          </tbody></table>
          <div style="margin-top:8px;font-weight:700;">Amount: ₹${p.amount}/- (Rs. ${p.amountWords})</div>
        </div>
      `).join("");
    }

    if (mode === "SEATING") {
      const sb = bundle.seatingBill;
      return `
        <div class="bill-sheet">
          <h4 style="text-align:center;margin:0;">${esc(college)} — Seating Plan Remuneration Bill</h4>
          <table><thead><tr><th>Date</th><th>Rate</th><th>M Str</th><th>E Str</th><th>M Amt</th><th>E Amt</th><th>Total</th></tr></thead><tbody>
            ${sb.rows.map((r, i) => `<tr><td>${esc(fmtDate(r.date))}</td>${i === 0 ? `<td rowspan="${sb.rows.length}">≤200: ₹30, &gt;200: ₹50</td>` : ""}<td>${r.mStr}</td><td>${r.eStr}</td><td>${r.mAmt}</td><td>${r.eAmt}</td><td><b>${r.total}</b></td></tr>`).join("")}
            <tr><td colspan="6" style="text-align:right;"><b>Total</b></td><td><b>₹${sb.grandTotal}/-</b></td></tr>
          </tbody></table>
          <div style="margin-top:8px;font-weight:700;">In Words: Rs. ${sb.grandTotalWords}</div>
        </div>
      `;
    }

    if (mode === "BEN") {
      const b = bundle.beneficiary;
      return `
        <div class="bill-sheet">
          <h4 style="text-align:center;margin:0;">Office of the Principal, ${esc(college)} (Centre ${esc(centreCode)})</h4>
          <table><thead><tr><th>Sr.</th><th>Name</th><th>Designation</th><th>Amount</th><th>Beneficiary ID</th></tr></thead><tbody>
            ${b.rows.map((r, i) => `<tr><td>${i + 1}</td><td style="text-align:left;"><b>${esc(r.name)}</b></td><td style="text-align:left;">${esc(r.desig)}</td><td style="text-align:right;"><b>${r.amount}/-</b></td><td><b>${esc(r.ben || "-")}</b></td></tr>`).join("")}
            <tr><td colspan="3"><b>Total</b></td><td style="text-align:right;"><b>₹${b.grandTotal}/-</b></td><td></td></tr>
          </tbody></table>
        </div>
      `;
    }

    const dates = bundle.dates;
    const rows = bundle.category2.rows;
    if (!rows.length) return `<div class="err">Category 2 mein koi record nahi mila.</div>`;
    return `
      <div class="bill-sheet">
        <h4 style="text-align:center;margin:0;">MAHARSHI DAYANAND UNIVERSITY ROHTAK</h4>
        <div style="font-weight:700;margin:4px 0 8px 0;">Bill for ${esc(title)} (${esc(fmtDate(bundle.fromDate))} to ${esc(fmtDate(bundle.toDate))}) — ${esc(college)} (${esc(centreCode)})</div>
        <table><thead>
          <tr><th rowspan="2">Sr.</th><th rowspan="2">Name</th><th rowspan="2">Designation</th><th rowspan="2">Session</th><th rowspan="2">Open</th><th colspan="${dates.length}">Dates</th><th rowspan="2">Close</th><th rowspan="2">Single</th><th rowspan="2">Double</th><th rowspan="2">Ses. Tot</th><th rowspan="2">M+E</th><th rowspan="2">Rate</th><th rowspan="2">Conv.</th><th rowspan="2">Net</th></tr>
          <tr>${dates.map((d) => `<th>${esc(fmtShort(d))}</th>`).join("")}</tr>
        </thead><tbody>
          ${rows.map((r) => `
            <tr>
              <td rowspan="2">${r.srNo}</td><td rowspan="2" style="text-align:left;"><b>${esc(r.name)}</b></td><td rowspan="2">${esc(r.role)}</td>
              <td>M</td><td></td>${dates.map((d) => `<td>${r.morning[d]?.present ? (r.morning[d].isDouble ? "P*" : "P") : ""}</td>`).join("")}<td></td><td>${r.mSingle}</td><td>${r.mDouble}</td><td>${r.mGrand}</td>
              <td rowspan="2"><b>${r.totalDuties}</b></td><td rowspan="2">${r.rate}</td><td rowspan="2">${r.conv}</td><td rowspan="2"><b>${r.netPayable}</b></td>
            </tr>
            <tr>
              <td>E</td><td>${r.hasOpen ? "P" : ""}</td>${dates.map((d) => `<td>${r.evening[d]?.present ? (r.evening[d].isDouble ? "P*" : "P") : ""}</td>`).join("")}<td>${r.hasClose ? "P" : ""}</td><td>${r.eSingle}</td><td>${r.eDouble}</td><td>${r.eGrand}</td>
            </tr>
          `).join("")}
          <tr><td colspan="${dates.length + 12}" style="text-align:left;"><b>Total Rs. ${bundle.category2.grandTotalWords}</b></td><td><b>TOTAL</b></td><td><b>₹${bundle.category2.grandTotal}</b></td></tr>
        </tbody></table>
      </div>
    `;
  }

  function exportExcel(bundle) {
    if (typeof window.XLSX === "undefined" || !bundle) return;
    const wb = window.XLSX.utils.book_new();
    const c2 = [["Sr.", "Name", "Designation", "M+E Duty", "Rate", "Conveyance", "Net Payable"],
      ...bundle.category2.rows.map((r) => [r.srNo, r.name, r.role, r.totalDuties, r.rate, r.conv, r.netPayable])];
    window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(c2), "Consolidated_Bill");
    const ben = [["Sr.", "Name", "Designation", "Amount", "Beneficiary ID"],
      ...bundle.beneficiary.rows.map((r, i) => [i + 1, r.name, r.desig, r.amount, r.ben])];
    window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(ben), "Beneficiary_Summary");
    window.XLSX.writeFile(wb, `MDU_Bills_${bundle.fromDate}_to_${bundle.toDate}.xlsx`);
  }

  container.querySelector("#billLoadDatesBtn").addEventListener("click", loadDates);

  container.querySelectorAll(".bill-gen").forEach((btn) => btn.addEventListener("click", async () => {
    const mode = btn.dataset.m;
    const fDate = normDateISO(container.querySelector("#billFrom").value) || activeDate;
    const tDate = normDateISO(container.querySelector("#billTo").value) || activeDate;
    const { records, staffList, foundPaths } = await readCentreDutyAndStaff();
    const bundle = buildBundle(records, staffList, fDate, tDate);
    if (!bundle) {
      const pathHint = foundPaths.length ? `Found nodes: ${foundPaths.join(", ")}` : "No duty nodes found in RTDB.";
      return setErr(`Selected range mein koi duty record nahi mila (Total RTDB duty rows read: ${records.length}). ${pathHint}`);
    }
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
    w.document.write(`<!DOCTYPE html><html><head><title>MDU Bill</title><style>@page{size:A4 ${printOrient};margin:8mm;}body{font-family:"Times New Roman",serif;color:#000;}.bill-sheet{border:1.5px solid #000;padding:12px;}table{width:100%;border-collapse:collapse;font-size:11px;text-align:center;}th,td{border:1px solid #000;padding:3px 5px;}</style></head><body>${html}<script>setTimeout(()=>window.print(),300)<\/script></body></html>`);
    w.document.close();
  });

  container.querySelector("#billLockBtn").addEventListener("click", async () => {
    const nextLocked = !isLocked;
    const fk = `${activeDate}_${activeShift.toLowerCase()}`;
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

  container.querySelector("#billFrom").value = "2026-12-11";
  container.querySelector("#billTo").value = activeDate;
  readCentreDutyAndStaff().catch(() => {});

  return () => {};
}

export const mountBillingBoard = mountBillingModule;
export const mountBillingStudio = mountBillingModule;
export default mountBillingModule;
