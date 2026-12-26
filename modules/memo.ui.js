import { ref, get, set, push, onValue } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { rtdb } from "../config/firebase-config.js";
import {
  getMyCentreCode,
  getMyUsername,
  subscribeCenterSection,
  normDateISO,
  normShift,
  cleanCode,
  isTruthy,
  makeFrameKey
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
  let memos = [];

  let unsubLocks = null;
  let unsubMemos = null;
  let unsubFrame = null;
  let destroyed = false;

  container.innerHTML = `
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

    <form id="memoForm" class="subbox row" style="margin-bottom:10px;">
      <input id="memoQpid" placeholder="QPID / Paper Code" required style="width:150px;" />
      <input id="memoRoom" placeholder="Room (e.g. Room No. 26)" style="width:170px;" />
      <input id="memoPresent" type="number" min="0" placeholder="Present" style="width:100px;" />
      <input id="memoAbsentRolls" placeholder="Absent Roll Nos (comma separated)" style="flex:1;min-width:220px;" />
      <input id="memoSheets" type="number" min="0" placeholder="Answer Sheets" style="width:130px;" />
      <button type="submit" id="memoSaveBtn">Save Memo</button>
    </form>

    <div class="subbox" style="margin-bottom:10px;">
      <strong>Day Strength Summary:</strong>
      <span id="memoStrengthText" class="small">Loading...</span>
    </div>

    <div id="memoListBox"></div>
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
    container.querySelector("#memoSaveBtn").disabled = isLocked;
  }

  function renderMemos() {
    const fk = makeFrameKey(activeDate, activeShift).toLowerCase();
    const filtered = memos.filter((m) => {
      const mFk = makeFrameKey(m.date || m.Date, m.shift || m.Shift).toLowerCase();
      return mFk === fk;
    });

    const box = container.querySelector("#memoListBox");
    if (!filtered.length) {
      box.innerHTML = `<small>No memos saved for ${esc(fmtDate(activeDate))} (${esc(activeShift)}).</small>`;
      return;
    }

    box.innerHTML = `<table><thead><tr><th>QPID</th><th>Room</th><th>Present</th><th>Absent Rolls</th><th>Sheets</th><th>Saved At</th></tr></thead><tbody>${
      filtered.map((m) => `
        <tr>
          <td><b>${esc(cleanCode(m.paperCode || m["Paper Code"] || ""))}</b></td>
          <td>${esc(m.room || m.RoomNo || "-")}</td>
          <td>${esc(m.present ?? 0)}</td>
          <td>${esc(m.absentRolls || "-")}</td>
          <td>${esc(m.sheets ?? 0)}</td>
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

      await syncLocks();
      renderMemos();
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

  container.querySelector("#memoForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (isLocked) return setErr("Memo locked hai.");
    try {
      const code = await getMyCentreCode();
      const user = String(username || getMyUsername() || "Pawan").trim();
      const payload = {
        username: user,
        date: activeDate,
        shift: activeShift,
        paperCode: cleanCode(container.querySelector("#memoQpid").value),
        room: container.querySelector("#memoRoom").value.trim(),
        present: Number(container.querySelector("#memoPresent").value || 0),
        absentRolls: container.querySelector("#memoAbsentRolls").value.trim(),
        sheets: Number(container.querySelector("#memoSheets").value || 0),
        updatedAt: new Date().toISOString()
      };
      const newRef = push(ref(rtdb, `centers/${code}/memos`));
      await set(newRef, payload);
      container.querySelector("#memoForm").reset();
      setOk("Memo saved.");
    } catch (err) {
      setErr(err.message || "Save failed.");
    }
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
      memos = Object.entries(val || {}).map(([id, item]) => ({ id, ...(item || {}) }));
      renderMemos();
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
