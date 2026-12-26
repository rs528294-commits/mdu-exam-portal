import { ref, get, set, update, onValue } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { rtdb } from "../config/firebase-config.js";
import {
  getMyCentreCode,
  getMyUsername,
  subscribeCenterSection,
  normDateISO,
  normShift,
  cleanCode,
  isTruthy,
  makeFrameKey,
  normUser
} from "../services/center-db.service.js";
import { loadExamDayStudents, loadSavedSeatingState } from "../services/seating.service.js";
import { saveFrameModuleLock } from "../services/master-control.service.js";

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

function seatKey(roll, code, room = "") {
  return `${String(roll ?? "").trim()}__${cleanCode(code)}__${String(room ?? "").trim().toLowerCase()}`;
}

function extractMemoLock(raw, dateStr, shiftStr) {
  if (!raw || typeof raw !== "object") return false;
  const targetDate = normDateISO(dateStr);
  const targetShift = normShift(shiftStr).toLowerCase();
  const fk = `${targetDate}_${targetShift}`;

  const entry = Object.entries(raw).find(
    ([k]) => String(k).trim().toLowerCase() === fk
  )?.[1];

  let frameLocked = null;
  if (entry && typeof entry === "object") {
    if (entry.memo && typeof entry.memo === "object") {
      frameLocked = entry.memo.locked === true || isTruthy(entry.memo.locked);
    } else if (entry.memo !== undefined) {
      frameLocked = entry.memo === true || isTruthy(entry.memo);
    }
  }

  const legacyLocked = Object.values(raw).some((item) => {
    if (!item || typeof item !== "object") return false;
    const mod = String(item.ModuleKey ?? item.moduleKey ?? "").trim().toLowerCase();
    const dt = normDateISO(item.Date ?? item.date ?? "");
    const sh = String(item.Shift ?? item.shift ?? "").trim().toLowerCase();
    const flag = item.IsLocked ?? item.isLocked ?? item.locked;
    return mod === "memo" && dt === targetDate && sh === targetShift && (flag === true || isTruthy(flag));
  });

  return Boolean(frameLocked === true || legacyLocked);
}

export function mountMemoBoard(container, { username, frame, onCounts }) {
  let activeDate = normDateISO(frame?.date) || new Date().toISOString().slice(0, 10);
  let activeShift = normShift(frame?.shift || "Morning");
  let isLocked = false;
  let lastLocksRaw = null;
  let loadSeq = 0;

  let dayStudents = [];
  let seatingRecords = [];
  let rosterRows = []; // merged students + seating with status flags
  let selectedQpid = "ALL";
  let selectedRoom = "ALL";
  let searchText = "";
  let memoHistory = [];
  let savedMeta = null;

  let unsubLocks = null;
  let unsubMemos = null;
  let unsubFrame = null;
  let destroyed = false;

  container.innerHTML = `
    <style>
      .memo-stats { display: flex; flex-wrap: wrap; gap: 8px; margin: 8px 0; }
      .memo-table-wrap { max-height: 440px; overflow: auto; border: 1px solid #cbd5e1; border-radius: 8px; background: #fff; }
      .memo-table-wrap th { position: sticky; top: 0; background: #f1f5f9; z-index: 2; }
      .memo-chk { width: 17px; height: 17px; cursor: pointer; }
      .memo-row-abs { background: #fef2f2; }
      .memo-row-umc { background: #fffbeb; }
      .memo-row-stray { background: #eff6ff; }
    </style>

    <div class="subbox row" style="justify-content:space-between;">
      <div class="row">
        <h3 style="margin:0;">3. Live Memo &amp; Absentee</h3>
        <span id="memoFrameBadge" class="badge badge-base">${esc(fmtDate(activeDate))} (${esc(activeShift)})</span>
        <span id="memoLockBadge" class="badge badge-base">Unlocked</span>
      </div>
      <div class="row">
        <input id="memoDateInput" type="date" value="${esc(activeDate)}" />
        <select id="memoShiftInput">
          <option value="Morning" ${activeShift === "Morning" ? "selected" : ""}>Morning</option>
          <option value="Evening" ${activeShift === "Evening" ? "selected" : ""}>Evening</option>
        </select>
        <button type="button" id="memoLoadBtn" class="secondary">Load Data</button>
        <button type="button" id="memoLockBtn" class="warn">Lock Memo</button>
      </div>
    </div>

    <div id="memoErr" class="err"></div>
    <div id="memoOk" class="ok"></div>

    <div class="subbox">
      <div class="row" style="justify-content:space-between;margin-bottom:6px;">
        <strong>Day Strength Summary: <span id="memoStrengthText" class="small">Loading...</span></strong>
        <div class="row">
          <button type="button" id="memoMarkAllPresentBtn" class="ghost">All Present</button>
          <button type="button" id="memoPrintBtn" class="secondary">Print Memo</button>
          <button type="button" id="memoSaveBtn">Save Memo</button>
        </div>
      </div>

      <div class="row" style="margin-bottom:8px;">
        <select id="memoQpidFilter" style="min-width:160px;"><option value="ALL">All QPIDs</option></select>
        <select id="memoRoomFilter" style="min-width:170px;"><option value="ALL">All Rooms</option></select>
        <input id="memoSearchInput" placeholder="Search Roll / Name / QPID" style="min-width:210px;" />
        <span id="memoSavedInfo" class="small" style="color:#475569;"></span>
      </div>

      <div class="memo-stats" id="memoStatsBar"></div>
    </div>

    <div class="memo-table-wrap" id="memoRosterWrap">
      <div style="padding:12px;color:#64748b;">Loading students...</div>
    </div>

    <div class="subbox" style="margin-top:12px;">
      <strong style="display:block;margin-bottom:6px;">Saved Memo Snapshots (This Frame)</strong>
      <div id="memoHistoryBox"><small>No saved snapshots.</small></div>
    </div>
  `;

  const setErr = (m) => { container.querySelector("#memoErr").textContent = m || ""; if (m) container.querySelector("#memoOk").textContent = ""; };
  const setOk = (m) => { container.querySelector("#memoOk").textContent = m || ""; if (m) container.querySelector("#memoErr").textContent = ""; };

  const dateEl = container.querySelector("#memoDateInput");
  const shiftEl = container.querySelector("#memoShiftInput");

  function applyLock() {
    const b = container.querySelector("#memoLockBadge");
    b.className = isLocked ? "badge badge-ov" : "badge badge-base";
    b.textContent = isLocked ? "Locked" : "Unlocked";
    container.querySelector("#memoLockBtn").textContent = isLocked ? "Unlock Memo" : "Lock Memo";
    ["#memoSaveBtn", "#memoMarkAllPresentBtn"].forEach((sel) => {
      container.querySelector(sel).disabled = isLocked;
    });
    container.querySelectorAll(".memo-chk, .memo-extra-inp").forEach((el) => {
      el.disabled = isLocked;
    });
  }

  function buildBaseRoster(students, seating) {
    const metaMap = new Map();
    students.forEach((s) => metaMap.set(`${s.roll}__${cleanCode(s.code)}`, s));

    const sourceList = seating.length
      ? [...seating].sort(
          (a, b) =>
            String(a.room).localeCompare(String(b.room), undefined, { numeric: true }) ||
            (Number(a.row) || 1) - (Number(b.row) || 1) ||
            (Number(a.bench) || 1) - (Number(b.bench) || 1)
        )
      : students.map((s) => ({
          roll: s.roll,
          code: s.code,
          room: "-",
          row: "-",
          bench: "-",
          course: s.course,
          sem: s.sem,
          subject: s.subject
        }));

    return sourceList.map((r, idx) => {
      const code = cleanCode(r.code);
      const st = metaMap.get(`${r.roll}__${code}`) || {};
      return {
        idx,
        roll: String(r.roll).trim(),
        name: String(st.name || r.name || "").trim(),
        code,
        course: String(r.course || st.course || "").trim(),
        sem: String(r.sem || st.sem || "").trim(),
        subject: String(r.subject || st.subject || "").trim(),
        room: String(r.room || "-").trim(),
        row: String(r.row || "-").trim(),
        bench: String(r.bench || "-").trim(),
        present: true,
        absent: false,
        stray: false,
        umc: false,
        extraCopies: 0
      };
    });
  }

  function applySavedMemoToRoster(savedMemo) {
    savedMeta = savedMemo || null;
    if (!savedMemo || !Array.isArray(savedMemo.items)) return;

    const byKey = new Map();
    const byRollCode = new Map();
    savedMemo.items.forEach((it) => {
      if (!it) return;
      const c = cleanCode(it.code || it.paperCode);
      const r = String(it.roll || "").trim();
      const rm = String(it.room || "").trim();
      byKey.set(seatKey(r, c, rm), it);
      byRollCode.set(`${r}__${c}`, it);
    });

    rosterRows.forEach((row) => {
      const hit = byKey.get(seatKey(row.roll, row.code, row.room)) || byRollCode.get(`${row.roll}__${row.code}`);
      if (!hit) return;
      const isAbs = Boolean(hit.absent) || hit.present === false;
      row.absent = isAbs;
      row.present = !isAbs;
      row.stray = Boolean(hit.stray);
      row.umc = Boolean(hit.umc);
      row.extraCopies = Math.max(0, Number(hit.extraCopies ?? (row.umc ? 1 : 0)) || 0);
    });
  }

  function populateFilterDropdowns() {
    const qSel = container.querySelector("#memoQpidFilter");
    const rSel = container.querySelector("#memoRoomFilter");
    const codes = [...new Set(rosterRows.map((r) => r.code).filter(Boolean))].sort();
    const rooms = [...new Set(rosterRows.map((r) => r.room).filter((x) => x && x !== "-"))].sort((a, b) =>
      a.localeCompare(b, undefined, { numeric: true })
    );

    qSel.innerHTML = `<option value="ALL">All QPIDs (${codes.length})</option>` +
      codes.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join("");
    if (codes.includes(selectedQpid)) qSel.value = selectedQpid;
    else selectedQpid = "ALL";

    rSel.innerHTML = `<option value="ALL">All Rooms (${rooms.length})</option>` +
      rooms.map((rm) => `<option value="${esc(rm)}">${esc(rm)}</option>`).join("");
    if (rooms.includes(selectedRoom)) rSel.value = selectedRoom;
    else selectedRoom = "ALL";
  }

  function computeStats(rows) {
    const total = rows.length;
    const absent = rows.filter((r) => r.absent).length;
    const present = total - absent;
    const stray = rows.filter((r) => r.stray).length;
    const umc = rows.filter((r) => r.umc).length;
    const extraCopies = rows.reduce((sum, r) => sum + (Number(r.extraCopies) || 0), 0);
    return { total, present, absent, stray, umc, extraCopies };
  }

  function renderStats() {
    const st = computeStats(rosterRows);
    container.querySelector("#memoStatsBar").innerHTML = `
      <span class="badge badge-base">Total: ${st.total}</span>
      <span class="badge badge-base">Present: ${st.present}</span>
      <span class="badge badge-ov">Absent: ${st.absent}</span>
      <span class="badge badge-base">Stray Case: ${st.stray}</span>
      <span class="badge badge-ov">UMC: ${st.umc}</span>
      <span class="badge badge-base">Extra Copies (UMC): ${st.extraCopies}</span>
    `;
    container.querySelector("#memoSavedInfo").textContent = savedMeta?.updatedAt
      ? `Last Saved: ${String(savedMeta.updatedAt).slice(0, 19).replace("T", " ")} by ${savedMeta.username || username || "pawan"}`
      : "Not saved yet for this frame";
  }

  function getFilteredRows() {
    const q = searchText.trim().toLowerCase();
    return rosterRows.filter((r) => {
      if (selectedQpid !== "ALL" && r.code !== selectedQpid) return false;
      if (selectedRoom !== "ALL" && r.room !== selectedRoom) return false;
      if (q) {
        const hay = `${r.roll} ${r.name} ${r.code} ${r.course} ${r.room}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderRoster() {
    renderStats();
    const wrap = container.querySelector("#memoRosterWrap");
    const rows = getFilteredRows();
    if (!rows.length) {
      wrap.innerHTML = `<div style="padding:14px;color:#64748b;">No students found for selected date/shift/filter.</div>`;
      return;
    }

    wrap.innerHTML = `
      <table>
        <thead>
          <tr>
            <th>#</th>
            <th>Room</th>
            <th>R-B</th>
            <th>Roll No</th>
            <th>QPID</th>
            <th>Course / Sem</th>
            <th>Present</th>
            <th>Absent</th>
            <th>Stray Case</th>
            <th>UMC</th>
            <th>Extra Copy (UMC)</th>
          </tr>
        </thead>
        <tbody>
          ${rows.map((r) => {
            const cls = r.umc ? "memo-row-umc" : r.absent ? "memo-row-abs" : r.stray ? "memo-row-stray" : "";
            return `
              <tr class="${cls}">
                <td>${r.idx + 1}</td>
                <td>${esc(r.room)}</td>
                <td>${esc(r.row)}-${esc(r.bench)}</td>
                <td><b>${esc(r.roll)}</b>${r.name ? `<div class="small">${esc(r.name)}</div>` : ""}</td>
                <td><b>${esc(r.code)}</b></td>
                <td>${esc(r.course)}${r.sem ? ` (S-${esc(r.sem)})` : ""}</td>
                <td style="text-align:center;">
                  <input type="checkbox" class="memo-chk memo-pres" data-i="${r.idx}" ${r.present ? "checked" : ""} ${isLocked ? "disabled" : ""} />
                </td>
                <td style="text-align:center;">
                  <input type="checkbox" class="memo-chk memo-abs" data-i="${r.idx}" ${r.absent ? "checked" : ""} ${isLocked ? "disabled" : ""} />
                </td>
                <td style="text-align:center;">
                  <input type="checkbox" class="memo-chk memo-stray" data-i="${r.idx}" ${r.stray ? "checked" : ""} ${isLocked ? "disabled" : ""} />
                </td>
                <td style="text-align:center;">
                  <input type="checkbox" class="memo-chk memo-umc" data-i="${r.idx}" ${r.umc ? "checked" : ""} ${isLocked ? "disabled" : ""} />
                </td>
                <td style="text-align:center;">
                  <input type="number" min="0" max="20" class="memo-extra-inp" data-i="${r.idx}" value="${r.extraCopies}" style="width:66px;" ${isLocked ? "disabled" : ""} />
                </td>
              </tr>
            `;
          }).join("")}
        </tbody>
      </table>
    `;

    wrap.querySelectorAll(".memo-pres").forEach((chk) => chk.addEventListener("change", () => {
      const r = rosterRows[Number(chk.dataset.i)];
      if (!r) return;
      r.present = chk.checked;
      r.absent = !chk.checked;
      renderRoster();
    }));

    wrap.querySelectorAll(".memo-abs").forEach((chk) => chk.addEventListener("change", () => {
      const r = rosterRows[Number(chk.dataset.i)];
      if (!r) return;
      r.absent = chk.checked;
      r.present = !chk.checked;
      if (r.absent) { r.umc = false; r.extraCopies = 0; }
      renderRoster();
    }));

    wrap.querySelectorAll(".memo-stray").forEach((chk) => chk.addEventListener("change", () => {
      const r = rosterRows[Number(chk.dataset.i)];
      if (!r) return;
      r.stray = chk.checked;
      renderStats();
    }));

    wrap.querySelectorAll(".memo-umc").forEach((chk) => chk.addEventListener("change", () => {
      const r = rosterRows[Number(chk.dataset.i)];
      if (!r) return;
      r.umc = chk.checked;
      if (r.umc) {
        r.absent = false;
        r.present = true;
        if (!r.extraCopies) r.extraCopies = 1;
      } else {
        r.extraCopies = 0;
      }
      renderRoster();
    }));

    wrap.querySelectorAll(".memo-extra-inp").forEach((inp) => inp.addEventListener("change", () => {
      const r = rosterRows[Number(inp.dataset.i)];
      if (!r) return;
      r.extraCopies = Math.max(0, Number(inp.value) || 0);
      renderStats();
    }));
  }

  function renderHistory() {
    const fk = makeFrameKey(activeDate, activeShift).toLowerCase();
    const list = memoHistory.filter((m) => {
      const mFk = makeFrameKey(m.date || m.Date, m.shift || m.Shift).toLowerCase();
      return mFk === fk;
    });
    const box = container.querySelector("#memoHistoryBox");
    if (!list.length) {
      box.innerHTML = `<small>No saved memo snapshots for ${esc(fmtDate(activeDate))} (${esc(activeShift)}).</small>`;
      return;
    }
    box.innerHTML = `<table><thead><tr><th>Frame</th><th>Total</th><th>Present</th><th>Absent</th><th>Stray</th><th>UMC</th><th>Extra Copies</th><th>Saved At</th></tr></thead><tbody>${
      list.map((m) => `
        <tr>
          <td>${esc(m._key || fk)}</td>
          <td>${esc(m.total ?? 0)}</td>
          <td>${esc(m.presentCount ?? 0)}</td>
          <td>${esc(m.absentCount ?? 0)}</td>
          <td>${esc(m.strayCount ?? 0)}</td>
          <td>${esc(m.umcCount ?? 0)}</td>
          <td>${esc(m.extraCopiesTotal ?? 0)}</td>
          <td>${esc(String(m.updatedAt || "").slice(0, 19).replace("T", " "))}</td>
        </tr>
      `).join("")
    }</tbody></table>`;
  }

  async function syncLocks() {
    if (lastLocksRaw) {
      isLocked = extractMemoLock(lastLocksRaw, activeDate, activeShift);
      applyLock();
    }
    try {
      const code = await getMyCentreCode();
      const snap = await get(ref(rtdb, `centers/${code}/locks`));
      if (destroyed) return;
      lastLocksRaw = snap.exists() ? snap.val() : null;
      isLocked = extractMemoLock(lastLocksRaw, activeDate, activeShift);
      applyLock();
    } catch (_) {}
  }

  async function loadFrameData() {
    const seq = ++loadSeq;
    dateEl.value = activeDate;
    shiftEl.value = activeShift;
    container.querySelector("#memoFrameBadge").textContent = `${fmtDate(activeDate)} (${activeShift})`;
    setErr("");

    try {
      const dayData = await loadExamDayStudents(activeDate, activeShift, username);
      if (destroyed || seq !== loadSeq) return;
      dayStudents = dayData.students || [];
      onCounts?.({ students: dayStudents.length });

      const lookup = { byRollCode: dayData.byRollCode, byCode: dayData.byCode };
      const saved = await loadSavedSeatingState(activeDate, activeShift, username, lookup);
      if (destroyed || seq !== loadSeq) return;
      seatingRecords = saved.records || [];

      const byCode = new Map();
      dayStudents.forEach((s) => byCode.set(s.code, (byCode.get(s.code) || 0) + 1));
      const summary = [...byCode.entries()].map(([c, n]) => `${c} (${n})`).join(", ");
      container.querySelector("#memoStrengthText").textContent =
        summary ? `${dayStudents.length} students | Seated: ${seatingRecords.length} | QPIDs: ${summary}` : "No scheduled students for this frame.";

      rosterRows = buildBaseRoster(dayStudents, seatingRecords);
      populateFilterDropdowns();

      const code = await getMyCentreCode();
      const fk = makeFrameKey(activeDate, activeShift);
      const memoSnap = await get(ref(rtdb, `centers/${code}/memos/${fk}`)).catch(() => null);
      if (destroyed || seq !== loadSeq) return;
      if (memoSnap?.exists()) {
        applySavedMemoToRoster(memoSnap.val());
      } else {
        const matched = memoHistory.find((m) => makeFrameKey(m.date || m.Date, m.shift || m.Shift).toLowerCase() === fk.toLowerCase());
        if (matched) applySavedMemoToRoster(matched);
        else savedMeta = null;
      }

      await syncLocks();
      renderRoster();
      renderHistory();
    } catch (e) {
      if (!destroyed && seq === loadSeq) setErr(e.message || "Failed to load memo data.");
    }
  }

  container.querySelector("#memoLoadBtn").addEventListener("click", () => {
    activeDate = normDateISO(dateEl.value) || activeDate;
    activeShift = normShift(shiftEl.value || activeShift);
    loadFrameData();
  });

  container.querySelector("#memoLockBtn").addEventListener("click", async () => {
    await saveFrameModuleLock(activeDate, activeShift, "memo", !isLocked, username);
    await syncLocks();
  });

  container.querySelector("#memoQpidFilter").addEventListener("change", (e) => { selectedQpid = e.target.value; renderRoster(); });
  container.querySelector("#memoRoomFilter").addEventListener("change", (e) => { selectedRoom = e.target.value; renderRoster(); });
  container.querySelector("#memoSearchInput").addEventListener("input", (e) => { searchText = e.target.value; renderRoster(); });

  container.querySelector("#memoMarkAllPresentBtn").addEventListener("click", () => {
    if (isLocked) return setErr("Memo locked hai.");
    rosterRows.forEach((r) => { r.present = true; r.absent = false; });
    renderRoster();
    setOk("All visible/frame students marked Present.");
  });

  container.querySelector("#memoSaveBtn").addEventListener("click", async () => {
    if (isLocked) return setErr("Memo locked hai.");
    try {
      const code = await getMyCentreCode();
      const user = normUser(username || getMyUsername() || "pawan");
      const fk = makeFrameKey(activeDate, activeShift);
      const st = computeStats(rosterRows);
      const absentRolls = rosterRows.filter((r) => r.absent).map((r) => r.roll);
      const strayRolls = rosterRows.filter((r) => r.stray).map((r) => r.roll);
      const umcRolls = rosterRows.filter((r) => r.umc).map((r) => r.roll);

      const payload = {
        username: user,
        date: activeDate,
        shift: activeShift,
        total: st.total,
        presentCount: st.present,
        absentCount: st.absent,
        strayCount: st.stray,
        umcCount: st.umc,
        extraCopiesTotal: st.extraCopies,
        absentRolls,
        strayRolls,
        umcRolls,
        items: rosterRows.map((r) => ({
          roll: r.roll,
          name: r.name,
          code: r.code,
          course: r.course,
          sem: r.sem,
          room: r.room,
          row: r.row,
          bench: r.bench,
          present: r.present,
          absent: r.absent,
          stray: r.stray,
          umc: r.umc,
          extraCopies: r.extraCopies
        })),
        updatedAt: new Date().toISOString()
      };

      await set(ref(rtdb, `centers/${code}/memos/${fk}`), payload);
      await update(ref(rtdb, `centers/${code}/memos/${fk}/summary`), {
        total: st.total,
        presentCount: st.present,
        absentCount: st.absent,
        strayCount: st.stray,
        umcCount: st.umc,
        extraCopiesTotal: st.extraCopies
      }).catch(() => null);

      savedMeta = payload;
      renderStats();
      setOk(`Memo saved (${st.present} Present, ${st.absent} Absent, ${st.stray} Stray, ${st.umc} UMC, ${st.extraCopies} Extra Copies).`);
    } catch (err) {
      setErr(err.message || "Save failed.");
    }
  });

  container.querySelector("#memoPrintBtn").addEventListener("click", () => {
    const st = computeStats(rosterRows);
    const rows = getFilteredRows();
    const w = window.open("", "_blank");
    w.document.write(`<!DOCTYPE html><html><head><title>Exam Memo</title><style>
      body{font-family:Arial,sans-serif;color:#000;margin:10px;}
      h3{margin:0 0 6px 0;}
      table{width:100%;border-collapse:collapse;font-size:12px;}
      th,td{border:1px solid #000;padding:4px 6px;text-align:left;}
    </style></head><body>
      <h3>Exam Memo — ${esc(fmtDate(activeDate))} (${esc(activeShift)})</h3>
      <p>Total: ${st.total} | Present: ${st.present} | Absent: ${st.absent} | Stray: ${st.stray} | UMC: ${st.umc} | Extra Copies: ${st.extraCopies}</p>
      <table><thead><tr><th>#</th><th>Room</th><th>Roll No</th><th>QPID</th><th>Status</th><th>Stray</th><th>UMC</th><th>Extra Copy</th></tr></thead><tbody>${
        rows.map((r, i) => `<tr><td>${i + 1}</td><td>${esc(r.room)}</td><td><b>${esc(r.roll)}</b></td><td>${esc(r.code)}</td><td>${r.absent ? "ABSENT" : "PRESENT"}</td><td>${r.stray ? "YES" : "-"}</td><td>${r.umc ? "YES" : "-"}</td><td>${r.extraCopies || 0}</td></tr>`).join("")
      }</tbody></table>
      <script>setTimeout(()=>window.print(),300)<\/script>
    </body></html>`);
    w.document.close();
  });

  unsubLocks = subscribeCenterSection("locks", (raw) => {
    if (destroyed) return;
    lastLocksRaw = raw;
    isLocked = extractMemoLock(raw, activeDate, activeShift);
    applyLock();
  });

  getMyCentreCode().then((code) => {
    if (destroyed || !code) return;
    unsubMemos = onValue(ref(rtdb, `centers/${code}/memos`), (snap) => {
      if (destroyed) return;
      const val = snap.exists() ? snap.val() : {};
      memoHistory = Object.entries(val || {})
        .filter(([, item]) => item && typeof item === "object")
        .map(([k, item]) => ({ _key: k, ...item }));
      const fk = makeFrameKey(activeDate, activeShift).toLowerCase();
      const cur = memoHistory.find((m) => String(m._key || "").toLowerCase() === fk);
      if (cur && Array.isArray(cur.items) && rosterRows.length) {
        applySavedMemoToRoster(cur);
        renderRoster();
      }
      renderHistory();
    });
  });

  if (window.mduPortal?.onFrameChange) {
    unsubFrame = window.mduPortal.onFrameChange((next) => {
      if (next.view && next.view !== "memo") return;
      activeDate = normDateISO(next.date) || activeDate;
      activeShift = normShift(next.shift || activeShift);
      loadFrameData();
    });
  }

  loadFrameData();

  return () => {
    destroyed = true;
    [unsubLocks, unsubMemos, unsubFrame].forEach((fn) => fn?.());
  };
}
