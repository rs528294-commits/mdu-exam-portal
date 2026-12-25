import {
  buildSeatingRoomSummary,
  subscribeDutyShift,
  saveDutyAssignment,
  deleteDutyAssignment,
  clearDutyShift,
  listStaffMasterRecords
} from "../services/duty.service.js";
import { subscribeSeatingFrame, loadEffectiveRoomsForFrame, normalizeDateISO } from "../services/seating.service.js";
import { subscribeCenterSection } from "../services/center-db.service.js";
import { subscribeFrameLocks, saveFrameModuleLock, normalizeQpid } from "../services/master-control.service.js";

function esc(v) {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtDate(iso) {
  const p = String(iso || "").split("-");
  return p.length === 3 && p[0].length === 4 ? `${p[2]}-${p[1]}-${p[0]}` : iso || "";
}

function isLockedFlag(entry) {
  if (entry === true || entry === 1) return true;
  if (!entry || typeof entry !== "object") return false;
  const v = entry.locked ?? entry.isLocked ?? entry.IsLocked;
  return v === true || v === 1 || String(v).toLowerCase() === "true" || String(v).toLowerCase() === "yes";
}

const DUTY_ROLES = [
  "Invigilator",
  "Deputy Superintendent",
  "Chief Clerk",
  "Asstt.",
  "Clerk",
  "Daftari",
  "Waterman",
  "Sweeper",
  "Chowkidar"
];

export function mountDutyBoard(container, { username, frame, onCounts }) {
  let activeDate = normalizeDateISO(frame?.date) || new Date().toISOString().slice(0, 10);
  let activeShift = frame?.shift || "Morning";
  let isLocked = false;

  let staffMaster = [];
  let effectiveRooms = [];
  let seatingSummaryByRoom = {};
  let dutyRecords = [];
  let editingId = "";

  let unsubStaff = null;
  let unsubSeating = null;
  let unsubDuty = null;
  let unsubLocks = null;
  let unsubFrame = null;
  let destroyed = false;

  container.innerHTML = `
    <div class="subbox">
      <div class="row" style="justify-content:space-between;">
        <div class="row">
          <h3 style="margin:0;">Staff Duty Board</h3>
          <span id="dutyBadge" class="badge badge-base">Loading...</span>
          <span id="dutyFrameChip" class="badge badge-base">${esc(fmtDate(activeDate))} (${esc(activeShift)})</span>
        </div>
        <div class="row">
          <button type="button" id="dutyLockBtn" class="warn">Lock Duty Board</button>
          <button type="button" id="dutyClearBtn" class="ghost">Clear Frame Duties</button>
        </div>
      </div>
    </div>

    <div id="dutyErr" class="err"></div>
    <div id="dutyOk" class="ok"></div>

    <form id="dutyForm" class="subbox">
      <div class="row" style="margin-bottom:8px;">
        <label class="small fw-bold">Role:
          <select id="dutyRole">
            ${DUTY_ROLES.map((r) => `<option value="${esc(r)}">${esc(r)}</option>`).join("")}
          </select>
        </label>
        <label class="small fw-bold">Room No.:
          <select id="dutyRoom" style="min-width:160px;"></select>
        </label>
        <label class="small fw-bold">Staff Member:
          <select id="dutyStaff" style="min-width:220px;"></select>
        </label>
        <label class="small fw-bold">Beneficiary ID:
          <input id="dutyBenId" placeholder="BEN..." style="width:140px;" />
        </label>
      </div>
      <div class="row">
        <label class="small fw-bold">Roll Range (Auto from Seating):
          <input id="dutyRollRange" placeholder="Auto-filled on Room select" style="min-width:220px;" />
        </label>
        <label class="small fw-bold">Seats:
          <input id="dutySeats" type="number" min="0" value="0" style="width:85px;" />
        </label>
        <label class="small fw-bold">QPIDs:
          <input id="dutyCodes" placeholder="Auto-filled" style="min-width:180px;" />
        </label>
        <button type="submit" id="dutySubmitBtn">Assign Duty</button>
        <button type="button" id="dutyCancelEditBtn" class="ghost hidden">Cancel Edit</button>
      </div>
    </form>

    <div class="subbox row" style="justify-content:center;">
      <button type="button" id="dutyPrintChartBtn">Print Duty Chart</button>
      <button type="button" id="dutyPrintSlipsBtn" class="secondary">Print Duty Slips</button>
      <button type="button" id="dutyExcelBtn" class="ghost">Download Excel (.xlsx)</button>
    </div>

    <div style="overflow:auto;border:1px solid #e2e8f0;border-radius:8px;">
      <table style="margin:0;">
        <thead>
          <tr>
            <th>Room</th>
            <th>Role</th>
            <th>Staff Name</th>
            <th>Beneficiary ID</th>
            <th>Seats</th>
            <th>Roll Range</th>
            <th>QPIDs</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody id="dutyTableBody"></tbody>
      </table>
    </div>
  `;

  const setErr = (m) => { container.querySelector("#dutyErr").textContent = m || ""; if (m) container.querySelector("#dutyOk").textContent = ""; };
  const setOk = (m) => { container.querySelector("#dutyOk").textContent = m || ""; if (m) container.querySelector("#dutyErr").textContent = ""; };

  const roleEl = container.querySelector("#dutyRole");
  const roomEl = container.querySelector("#dutyRoom");
  const staffEl = container.querySelector("#dutyStaff");
  const benEl = container.querySelector("#dutyBenId");
  const rangeEl = container.querySelector("#dutyRollRange");
  const seatsEl = container.querySelector("#dutySeats");
  const codesEl = container.querySelector("#dutyCodes");
  const submitBtn = container.querySelector("#dutySubmitBtn");
  const cancelBtn = container.querySelector("#dutyCancelEditBtn");

  function syncRoomSeatingDetails(force = false) {
    const rName = roomEl.value || "";
    const sum = seatingSummaryByRoom[rName.trim().toLowerCase()];
    if (!sum) {
      if (force) {
        rangeEl.value = "";
        seatsEl.value = "0";
        codesEl.value = "";
      }
      return;
    }
    if (force || !rangeEl.value.trim()) rangeEl.value = sum.rollRange || "";
    if (force || Number(seatsEl.value) === 0) seatsEl.value = String(sum.seats || 0);
    if (force || !codesEl.value.trim()) codesEl.value = (sum.codes || []).join(", ");
  }

  function renderRoomOptions() {
    const prev = roomEl.value;
    const names = [...new Set([
      ...effectiveRooms.map((r) => r.name),
      ...Object.values(seatingSummaryByRoom).map((s) => s.room)
    ])].filter(Boolean);

    roomEl.innerHTML =
      `<option value="">Office / Center Duty (No Room)</option>` +
      names.map((n) => {
        const meta = seatingSummaryByRoom[n.trim().toLowerCase()];
        const tag = meta ? ` (${meta.seats} seats)` : "";
        return `<option value="${esc(n)}">${esc(n)}${esc(tag)}</option>`;
      }).join("");
    if (names.includes(prev)) roomEl.value = prev;
    syncRoomSeatingDetails(false);
  }

  function renderStaffOptions() {
    const prev = staffEl.value;
    staffEl.innerHTML =
      `<option value="">Select Staff Member</option>` +
      staffMaster.map((s) => {
        const label = s.designation ? `${s.name} — ${s.designation}` : s.name;
        return `<option value="${esc(s.name)}" data-ben="${esc(s.beneficiaryId)}">${esc(label)}</option>`;
      }).join("");
    if (staffMaster.some((s) => s.name === prev)) staffEl.value = prev;
  }

  function resetForm() {
    editingId = "";
    container.querySelector("#dutyForm").reset();
    benEl.value = "";
    rangeEl.value = "";
    seatsEl.value = "0";
    codesEl.value = "";
    submitBtn.textContent = "Assign Duty";
    cancelBtn.classList.add("hidden");
  }

  function renderTable() {
    const tbody = container.querySelector("#dutyTableBody");
    if (!dutyRecords.length) {
      tbody.innerHTML = `<tr><td colspan="8" style="text-align:center;color:#64748b;">No duties assigned for ${esc(fmtDate(activeDate))} (${esc(activeShift)}).</td></tr>`;
      return;
    }

    tbody.innerHTML = dutyRecords.map((r) => `
      <tr>
        <td><b>${esc(r.room || "CENTER")}</b></td>
        <td>${esc(r.role)}</td>
        <td><b>${esc(r.staffName)}</b></td>
        <td>${r.beneficiaryId ? `<span class="badge badge-base">${esc(r.beneficiaryId)}</span>` : "-"}</td>
        <td>${esc(r.seats || 0)}</td>
        <td>${esc(r.rollRange || "-")}</td>
        <td>${esc((r.codes || []).join(", ") || "-")}</td>
        <td>
          <button type="button" class="ghost" data-edit="${esc(r.id)}" ${isLocked ? "disabled" : ""}>Edit</button>
          <button type="button" class="ghost" data-del="${esc(r.id)}" ${isLocked ? "disabled" : ""}>Del</button>
        </td>
      </tr>
    `).join("");

    tbody.querySelectorAll("[data-edit]").forEach((btn) =>
      btn.addEventListener("click", () => {
        const rec = dutyRecords.find((x) => x.id === btn.dataset.edit);
        if (!rec) return;
        editingId = rec.id;
        roleEl.value = rec.role || "Invigilator";
        roomEl.value = rec.room || "";
        staffEl.value = rec.staffName || "";
        benEl.value = rec.beneficiaryId || "";
        rangeEl.value = rec.rollRange || "";
        seatsEl.value = String(rec.seats || 0);
        codesEl.value = (rec.codes || []).join(", ");
        submitBtn.textContent = "Update Duty";
        cancelBtn.classList.remove("hidden");
      })
    );

    tbody.querySelectorAll("[data-del]").forEach((btn) =>
      btn.addEventListener("click", async () => {
        if (isLocked) return setErr("Duty Board locked hai.");
        if (!confirm("Duty entry delete karein?")) return;
        try {
          await deleteDutyAssignment(activeDate, activeShift, btn.dataset.del);
          setOk("Duty deleted.");
        } catch (e) { setErr(e.message); }
      })
    );
  }

  function applyLockState() {
    const lockBtn = container.querySelector("#dutyLockBtn");
    lockBtn.className = isLocked ? "secondary" : "warn";
    lockBtn.textContent = isLocked ? "Unlock Duty Board" : "Lock Duty Board";
    submitBtn.disabled = isLocked;
    container.querySelector("#dutyClearBtn").disabled = isLocked;
    renderTable();
  }

  roomEl.addEventListener("change", () => syncRoomSeatingDetails(true));
  staffEl.addEventListener("change", () => {
    const opt = staffEl.selectedOptions?.[0];
    const ben = opt?.dataset?.ben || "";
    if (ben) benEl.value = ben;
  });
  cancelBtn.addEventListener("click", resetForm);

  container.querySelector("#dutyForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (isLocked) return setErr("Duty Board locked hai.");
    const staffName = staffEl.value.trim();
    const role = roleEl.value.trim();
    const room = roomEl.value.trim();
    if (!staffName) return setErr("Staff Member select karein.");

    // Strict same-shift duplicate guard (same staff assigned twice in same shift)
    const dup = dutyRecords.find(
      (r) => r.id !== editingId && r.staffName.toLowerCase() === staffName.toLowerCase()
    );
    if (dup) {
      return setErr(`${staffName} ki duty already ${dup.room || "CENTER"} (${dup.role}) mein lagi hai.`);
    }

    const codes = codesEl.value
      .split(/[\s,]+/)
      .map(normalizeQpid)
      .filter(Boolean);

    try {
      await saveDutyAssignment(
        activeDate,
        activeShift,
        {
          id: editingId || `${role}_${room || "center"}_${staffName}`,
          role,
          room,
          staffName,
          beneficiaryId: benEl.value.trim().toUpperCase(),
          rollRange: rangeEl.value.trim(),
          seats: Number(seatsEl.value) || 0,
          codes
        },
        username
      );
      setOk(editingId ? "Duty updated." : "Duty assigned & saved.");
      resetForm();
    } catch (err) { setErr(err.message); }
  });

  container.querySelector("#dutyLockBtn").addEventListener("click", async () => {
    try {
      await saveFrameModuleLock(activeDate, activeShift, "duty", !isLocked, username);
      setOk(`Duty Board ${!isLocked ? "locked" : "unlocked"}.`);
    } catch (e) { setErr(e.message); }
  });

  container.querySelector("#dutyClearBtn").addEventListener("click", async () => {
    if (isLocked) return setErr("Duty Board locked hai.");
    if (!confirm(`Clear all duties for ${fmtDate(activeDate)} (${activeShift})?`)) return;
    await clearDutyShift(activeDate, activeShift);
    resetForm();
    setOk("Frame duties cleared.");
  });

  function openPrint(title, bodyHtml) {
    if (!dutyRecords.length) return setErr("Print karne ke liye koi duty entry nahi hai.");
    const w = window.open("", "_blank");
    w.document.write(`<!DOCTYPE html><html><head><title>${esc(title)}</title><style>
      @page { size: A4 portrait; margin: 10mm; }
      body { font-family: Arial, sans-serif; color: #000; margin: 0; }
      table { width: 100%; border-collapse: collapse; font-size: 12px; }
      th, td { border: 1px solid #000; padding: 6px; text-align: left; }
      .slip { border: 1.5px solid #000; padding: 12px; margin-bottom: 12px; page-break-inside: avoid; }
    </style></head><body>${bodyHtml}<script>setTimeout(()=>window.print(),250)<\/script></body></html>`);
    w.document.close();
  }

  container.querySelector("#dutyPrintChartBtn").addEventListener("click", () => {
    const prof = window.mduPortal?.getProfile() || {};
    const rows = dutyRecords.map((r, i) => `
      <tr>
        <td>${i + 1}</td>
        <td>${esc(r.room || "CENTER")}</td>
        <td>${esc(r.role)}</td>
        <td>${esc(r.staffName)}</td>
        <td>${esc(r.beneficiaryId || "-")}</td>
        <td>${esc(r.seats || 0)}</td>
        <td>${esc(r.rollRange || "-")}</td>
        <td>${esc((r.codes || []).join(", ") || "-")}</td>
      </tr>
    `).join("");
    openPrint(
      "Staff Duty Chart",
      `<h3 style="text-align:center;margin:0 0 4px;">${esc(prof.collegeName || "GOVT. COLLEGE SAMPLA")} (${esc(prof.centreCode || "819")})</h3>
       <div style="text-align:center;margin-bottom:10px;"><b>Staff Duty Chart</b> — ${esc(fmtDate(activeDate))} (${esc(activeShift)})</div>
       <table><thead><tr><th>#</th><th>Room</th><th>Role</th><th>Staff Name</th><th>Ben ID</th><th>Seats</th><th>Roll Range</th><th>QPIDs</th></tr></thead><tbody>${rows}</tbody></table>`
    );
  });

  container.querySelector("#dutyPrintSlipsBtn").addEventListener("click", () => {
    const prof = window.mduPortal?.getProfile() || {};
    const slips = dutyRecords.map((r) => `
      <div class="slip">
        <div><b>${esc(prof.collegeName || "GOVT. COLLEGE SAMPLA")} (${esc(prof.centreCode || "819")})</b> — Duty Slip</div>
        <div style="margin-top:6px;"><b>Date / Shift:</b> ${esc(fmtDate(activeDate))} (${esc(activeShift)}) | <b>Room:</b> ${esc(r.room || "CENTER")}</div>
        <div><b>Role:</b> ${esc(r.role)} | <b>Staff:</b> ${esc(r.staffName)} | <b>Ben ID:</b> ${esc(r.beneficiaryId || "-")}</div>
        <div><b>Seats:</b> ${esc(r.seats || 0)} | <b>Roll Range:</b> ${esc(r.rollRange || "-")} | <b>QPIDs:</b> ${esc((r.codes || []).join(", ") || "-")}</div>
      </div>
    `).join("");
    openPrint("Staff Duty Slips", slips);
  });

  container.querySelector("#dutyExcelBtn").addEventListener("click", () => {
    if (typeof window.XLSX === "undefined") return setErr("SheetJS (XLSX) load nahi hui.");
    if (!dutyRecords.length) return setErr("Export karne ke liye koi duty entry nahi hai.");
    const aoa = [
      ["Date", "Shift", "Room", "Role", "Staff Name", "Beneficiary ID", "Seats", "Roll Range", "QPIDs"],
      ...dutyRecords.map((r) => [
        fmtDate(activeDate),
        activeShift,
        r.room || "CENTER",
        r.role,
        r.staffName,
        r.beneficiaryId || "",
        r.seats || 0,
        r.rollRange || "",
        (r.codes || []).join(", ")
      ])
    ];
    const wb = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(aoa), "Staff_Duty");
    window.XLSX.writeFile(wb, `Staff_Duty_${activeDate}_${activeShift}.xlsx`);
  });

  async function bindFrame() {
    container.querySelector("#dutyFrameChip").textContent = `${fmtDate(activeDate)} (${activeShift})`;
    effectiveRooms = await loadEffectiveRoomsForFrame(activeDate, activeShift);
    if (destroyed) return;
    renderRoomOptions();

    unsubSeating?.();
    unsubDuty?.();
    unsubLocks?.();

    unsubSeating = subscribeSeatingFrame(activeDate, activeShift, (payload) => {
      if (destroyed) return;
      seatingSummaryByRoom = buildSeatingRoomSummary(payload);
      renderRoomOptions();
    });

    unsubDuty = subscribeDutyShift(activeDate, activeShift, ({ records, hasSaved }) => {
      if (destroyed) return;
      dutyRecords = records || [];
      onCounts?.({ staff: staffMaster.length });
      const badge = container.querySelector("#dutyBadge");
      badge.className = hasSaved ? "badge badge-base" : "badge badge-ov";
      badge.textContent = hasSaved ? `Saved (${dutyRecords.length})` : "No Duties Saved";
      renderTable();
    });

    unsubLocks = subscribeFrameLocks(activeDate, activeShift, (locks) => {
      if (destroyed) return;
      isLocked = isLockedFlag(locks?.duty);
      applyLockState();
    });
  }

  unsubStaff = subscribeCenterSection("staff", (raw) => {
    if (destroyed) return;
    staffMaster = listStaffMasterRecords(raw);
    onCounts?.({ staff: staffMaster.length });
    renderStaffOptions();
  });

  if (window.mduPortal?.onFrameChange) {
    unsubFrame = window.mduPortal.onFrameChange((next) => {
      activeDate = normalizeDateISO(next.date) || activeDate;
      activeShift = next.shift || activeShift;
      resetForm();
      bindFrame();
    });
  }

  bindFrame();

  return () => {
    destroyed = true;
    unsubStaff?.();
    unsubSeating?.();
    unsubDuty?.();
    unsubLocks?.();
    unsubFrame?.();
  };
}
