/* My Timetable — vanilla JS PWA */
"use strict";

/* ---------------- helpers ---------------- */
const $ = (id) => document.getElementById(id);
const pad = (n) => String(n).padStart(2, "0");
const todayStr = () => dateToStr(new Date());
function dateToStr(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function strToDate(s) { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); }
function timeToMin(t) { const [h, m] = t.split(":").map(Number); return h * 60 + m; }
function minToTime(min) { return `${pad(Math.floor(min / 60))}:${pad(min % 60)}`; }
function fmtTime12(t) {
  let [h, m] = t.split(":").map(Number);
  const ap = h >= 12 ? "PM" : "AM";
  h = h % 12 || 12;
  return `${h}:${pad(m)} ${ap}`;
}
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
function esc(s) { const d = document.createElement("div"); d.textContent = s; return d.innerHTML; }
function escA(s) { return esc(s).replace(/"/g, "&quot;"); }   // attribute-safe

const COLORS = ["#4f46e5", "#0891b2", "#059669", "#d97706", "#dc2626", "#c026d3", "#64748b"];
const NOTIFIED_KEY = "tt_notified";
const TASKS_KEY = "tt_tasks";

/* ---------------- state ---------------- */
let tasks = {};                 // id -> task
let currentDate = todayStr();   // date shown in day view / selected in month
let monthCursor = new Date();   // month shown in month view
let view = "day";
let editing = null;             // task being edited (or null)
let pendingDelete = null;

/* task shape:
   { id, title, notes, color, date:'YYYY-MM-DD', start:'HH:MM', end:'HH:MM',
     important, reminder(min before), repeat:'none|daily|weekdays|weekly|monthly',
     weeklyDays:[0..6], exceptions:[dates], done:{date:true}, updatedAt, deleted } */

/* ---------------- storage & sync ---------------- */
function loadLocal() {
  try { tasks = JSON.parse(localStorage.getItem(TASKS_KEY)) || {}; }
  catch { tasks = {}; }
}
function saveLocal() { localStorage.setItem(TASKS_KEY, JSON.stringify(tasks)); }

function upsertTask(t) {
  t.updatedAt = Date.now();
  tasks[t.id] = t;
  saveLocal();
  if (window.Sync && Sync.user) Sync.push(t);
  render();
}
function removeTask(id) {
  const t = tasks[id];
  if (!t) return;
  t.deleted = true;                      // tombstone so deletion syncs
  t.updatedAt = Date.now();
  saveLocal();
  if (window.Sync && Sync.user) Sync.push(t);
  render();
}
// merge remote task list (from Firestore snapshot)
function mergeRemote(remoteTasks) {
  let changed = false;
  for (const rt of remoteTasks) {
    const lt = tasks[rt.id];
    if (!lt || (rt.updatedAt || 0) >= (lt.updatedAt || 0)) { tasks[rt.id] = rt; changed = true; }
  }
  // push local tasks the server doesn't know about (or older there)
  const remoteIds = new Set(remoteTasks.map((t) => t.id));
  for (const id in tasks) {
    if (!remoteIds.has(id)) Sync.push(tasks[id]);
  }
  if (changed) { saveLocal(); render(); }
}

/* ---------------- recurrence ---------------- */
function occursOn(t, dateStr) {
  if (t.deleted) return false;
  if (!t.date) return false;               // anytime checklists never sit on a date
  if (dateStr < t.date) return false;
  if (t.exceptions && t.exceptions.includes(dateStr)) return false;
  if (t.repeat === "none" || !t.repeat) return t.date === dateStr;
  const d = strToDate(dateStr);
  const dow = d.getDay();
  switch (t.repeat) {
    case "daily": return true;
    case "weekdays": return dow >= 1 && dow <= 5;
    case "weekly": {
      const days = t.weeklyDays && t.weeklyDays.length ? t.weeklyDays : [strToDate(t.date).getDay()];
      return days.includes(dow);
    }
    case "monthly": return d.getDate() === strToDate(t.date).getDate();
    default: return false;
  }
}
function tasksOn(dateStr) {
  return Object.values(tasks)
    .filter((t) => occursOn(t, dateStr))
    .sort((a, b) => timeToMin(a.start) - timeToMin(b.start) || a.title.localeCompare(b.title));
}

/* ---------------- day view ---------------- */
function slotHeight() {
  return parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--slot-h"));
}

function renderDay() {
  const sh = slotHeight();
  const lines = $("gridLines");
  if (!lines.childElementCount) {
    let html = "";
    for (let i = 0; i < 48; i++) {
      const min = i * 30;
      const half = min % 60 !== 0;
      html += `<div class="grid-slot ${half ? "half" : ""}" style="top:${i * sh}px" data-min="${min}">` +
        (half ? "" : `<span class="slot-time">${fmtTime12(minToTime(min)).replace(":00", "")}</span>`) +
        `</div>`;
    }
    lines.innerHTML = html;
    lines.addEventListener("click", (e) => {
      const slot = e.target.closest(".grid-slot");
      if (slot) openModal(null, currentDate, minToTime(+slot.dataset.min));
    });
  }

  const layer = $("taskLayer");
  const dayTasks = tasksOn(currentDate);

  // simple overlap columns: greedy assignment
  const cols = [];
  const placed = dayTasks.map((t) => {
    const s = timeToMin(t.start), e = Math.max(timeToMin(t.end), s + 30);
    let c = 0;
    while (cols[c] && cols[c] > s) c++;
    cols[c] = e;
    return { t, s, e, c };
  });
  const nCols = Math.max(1, ...placed.map((p) => p.c + 1));

  layer.innerHTML = placed.map(({ t, s, e, c }) => {
    const top = (s / 30) * sh, h = ((e - s) / 30) * sh - 2;
    const w = 100 / nCols;
    const style = `top:${top}px;height:${h}px;left:${c * w}%;width:calc(${w}% - 4px);background:${t.color || COLORS[0]}`;
    const timeLine = `${fmtTime12(t.start)} – ${fmtTime12(t.end)}${t.repeat && t.repeat !== "none" ? " 🔁" : ""}`;
    if (t.kind === "list") {
      const p = listProgress(t, currentDate);
      const done = p.total > 0 && p.done === p.total;
      return `<div class="task-block ${done ? "done" : ""}" data-id="${t.id}" data-kind="list" style="${style}">
        <div class="t-title">${t.important ? "⭐" : ""}☑️ ${esc(t.title)}</div>
        <div class="t-time">${timeLine}</div>
        <span class="t-prog">${p.done}/${p.total}</span>
      </div>`;
    }
    const done = t.done && t.done[currentDate];
    return `<div class="task-block ${done ? "done" : ""}" data-id="${t.id}" style="${style}">
      <div class="t-title">${t.important ? "⭐" : ""}${esc(t.title)}</div>
      <div class="t-time">${timeLine}</div>
      <button class="t-check" data-check="${t.id}" title="Mark done">${done ? "↩" : "✓"}</button>
    </div>`;
  }).join("");

  // now line
  const nowLine = $("nowLine");
  if (currentDate === todayStr()) {
    const now = new Date();
    nowLine.style.top = ((now.getHours() * 60 + now.getMinutes()) / 30) * sh + "px";
    nowLine.classList.remove("hidden");
  } else nowLine.classList.add("hidden");
}

$("taskLayer").addEventListener("click", (e) => {
  const check = e.target.closest("[data-check]");
  if (check) {
    const t = tasks[check.dataset.check];
    t.done = t.done || {};
    t.done[currentDate] = !t.done[currentDate];
    upsertTask(t);
    return;
  }
  const block = e.target.closest(".task-block");
  if (block) {
    const t = tasks[block.dataset.id];
    if (t.kind === "list") openTickPanel(t, currentDate);
    else openModal(t);
  }
});

/* ---------------- month view ---------------- */
function renderMonth() {
  const y = monthCursor.getFullYear(), m = monthCursor.getMonth();
  const first = new Date(y, m, 1);
  const startDow = first.getDay();
  const grid = $("monthGrid");
  const today = todayStr();
  let html = "";
  for (let i = 0; i < 42; i++) {
    const d = new Date(y, m, 1 - startDow + i);
    const ds = dateToStr(d);
    const inMonth = d.getMonth() === m;
    const dayTasks = tasksOn(ds);
    const dots = dayTasks.slice(0, 6).map((t) =>
      `<span class="m-dot ${t.important ? "important" : ""}" style="background:${t.color || COLORS[0]}"></span>`).join("");
    html += `<div class="m-cell ${inMonth ? "" : "other"} ${ds === today ? "today" : ""} ${ds === currentDate ? "selected" : ""}" data-date="${ds}">
      <span class="m-num">${d.getDate()}</span><span class="m-dots">${dots}</span></div>`;
  }
  grid.innerHTML = html;

  // agenda under the calendar for the selected day
  const sel = tasksOn(currentDate);
  const d = strToDate(currentDate);
  const label = d.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
  $("monthAgenda").innerHTML = `<h3>${currentDate === today ? "Today" : currentDate === dateToStr(new Date(Date.now() + 864e5)) ? "Tomorrow" : ""} · ${label}</h3>` +
    (sel.length ? sel.map((t) => {
      const isList = t.kind === "list";
      const p = isList ? listProgress(t, currentDate) : null;
      const done = isList ? (p.total > 0 && p.done === p.total) : (t.done && t.done[currentDate]);
      return `<div class="agenda-item ${done ? "done" : ""}" data-id="${t.id}" ${isList ? 'data-kind="list"' : ""}>
        <span class="agenda-color" style="background:${t.color || COLORS[0]}"></span>
        <span class="agenda-time">${fmtTime12(t.start)}<br>${fmtTime12(t.end)}</span>
        <span class="agenda-title">${t.important ? "⭐ " : ""}${isList ? "☑️ " : ""}${esc(t.title)}</span>
        ${isList ? `<span class="list-prog ${done ? "full" : ""}">${p.done}/${p.total}</span>` : ""}
        ${t.repeat && t.repeat !== "none" ? "🔁" : ""}</div>`;
    }).join("") : `<p class="muted" style="padding:0 6px">Nothing planned. Tap ＋ to add something.</p>`);
}

$("monthGrid").addEventListener("click", (e) => {
  const cell = e.target.closest(".m-cell");
  if (cell) { currentDate = cell.dataset.date; render(); }
});
$("monthAgenda").addEventListener("click", (e) => {
  const item = e.target.closest(".agenda-item");
  if (!item) return;
  const t = tasks[item.dataset.id];
  if (t.kind === "list") openTickPanel(t, currentDate);
  else openModal(t);
});

/* ---------------- header / navigation ---------------- */
function renderHeader() {
  if (view === "lists") return;
  if (view === "day") {
    const d = strToDate(currentDate);
    const t = todayStr(), tm = dateToStr(new Date(Date.now() + 864e5));
    const prefix = currentDate === t ? "Today · " : currentDate === tm ? "Tomorrow · " : "";
    $("dateLabel").textContent = prefix + d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  } else {
    $("dateLabel").textContent = monthCursor.toLocaleDateString(undefined, { month: "long", year: "numeric" });
  }
}

function render() {
  renderHeader();
  if (view === "day") renderDay();
  else if (view === "month") renderMonth();
  else renderLists();
}

function setView(v) {
  view = v;
  $("dayTab").classList.toggle("active", v === "day");
  $("monthTab").classList.toggle("active", v === "month");
  $("listsTab").classList.toggle("active", v === "lists");
  $("dayView").classList.toggle("hidden", v !== "day");
  $("monthView").classList.toggle("hidden", v !== "month");
  $("listsView").classList.toggle("hidden", v !== "lists");
  document.querySelector(".nav-row").classList.toggle("hidden", v === "lists");
  render();
  if (v === "day") scrollToRelevant();
}

$("dayTab").onclick = () => setView("day");
$("monthTab").onclick = () => { monthCursor = strToDate(currentDate); setView("month"); };
$("listsTab").onclick = () => setView("lists");
$("prevBtn").onclick = () => nav(-1);
$("nextBtn").onclick = () => nav(1);
$("todayBtn").onclick = () => { currentDate = todayStr(); monthCursor = new Date(); render(); if (view === "day") scrollToRelevant(); };
$("dateLabel").onclick = () => { if (view === "month") { currentDate = dateToStr(new Date(monthCursor.getFullYear(), monthCursor.getMonth(), 1)); setView("day"); } };

function nav(dir) {
  if (view === "lists") return;
  if (view === "day") {
    const d = strToDate(currentDate);
    d.setDate(d.getDate() + dir);
    currentDate = dateToStr(d);
  } else {
    monthCursor = new Date(monthCursor.getFullYear(), monthCursor.getMonth() + dir, 1);
  }
  render();
}

function scrollToRelevant() {
  const sh = slotHeight();
  const dayTasks = tasksOn(currentDate);
  let min = currentDate === todayStr() ? new Date().getHours() * 60 - 60 : 8 * 60;
  if (dayTasks.length) min = Math.min(min, timeToMin(dayTasks[0].start));
  const y = Math.max(0, (min / 30) * sh - 20);
  window.scrollTo({ top: y });
}

/* ---------------- modal (add / edit) ---------------- */
function buildTimeSelects() {
  let opts = "";
  for (let i = 0; i < 48; i++) opts += `<option value="${minToTime(i * 30)}">${fmtTime12(minToTime(i * 30))}</option>`;
  const midnight = `<option value="24:00">12:00 AM (midnight)</option>`;
  $("fStart").innerHTML = opts;
  $("fEnd").innerHTML = opts + midnight;
  $("clStart").innerHTML = opts;
  $("clEnd").innerHTML = opts + midnight;
}
function buildColorChips() {
  $("colorChips").innerHTML = COLORS.map((c) =>
    `<button type="button" data-c="${c}" style="background:${c}"></button>`).join("");
  $("colorChips").addEventListener("click", (e) => {
    const b = e.target.closest("[data-c]");
    if (!b) return;
    $("colorChips").querySelectorAll("button").forEach((x) => x.classList.remove("on"));
    b.classList.add("on");
  });
}
function selectedColor() {
  const on = $("colorChips").querySelector("button.on");
  return on ? on.dataset.c : COLORS[0];
}
function setColor(c) {
  $("colorChips").querySelectorAll("button").forEach((x) => x.classList.toggle("on", x.dataset.c === c));
}
function selectedWeekdays() {
  return [...$("dayChips").querySelectorAll("button.on")].map((b) => +b.dataset.d);
}

$("dayChips").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (b) b.classList.toggle("on");
});
$("fRepeat").addEventListener("change", () => {
  $("weeklyDaysField").classList.toggle("hidden", $("fRepeat").value !== "weekly");
});

function openModal(task, date, start) {
  editing = task || null;
  $("modalTitle").textContent = task ? "Edit task" : "New task";
  $("deleteBtn").classList.toggle("hidden", !task);
  $("fTitle").value = task ? task.title : "";
  $("fDate").value = task ? task.date : (date || currentDate);
  $("fStart").value = task ? task.start : (start || "09:00");
  $("fEnd").value = task ? task.end : minToTime(Math.min(timeToMin(start || "09:00") + 60, 1440));
  $("fImportant").checked = task ? !!task.important : false;
  $("fReminder").value = task ? String(task.reminder ?? 5) : "5";
  $("fRepeat").value = task ? (task.repeat || "none") : "none";
  $("weeklyDaysField").classList.toggle("hidden", $("fRepeat").value !== "weekly");
  $("dayChips").querySelectorAll("button").forEach((b) =>
    b.classList.toggle("on", !!(task && task.weeklyDays && task.weeklyDays.includes(+b.dataset.d))));
  setColor(task ? (task.color || COLORS[0]) : COLORS[0]);
  $("fNotes").value = task ? (task.notes || "") : "";
  $("modalOverlay").classList.remove("hidden");
  if (!task) setTimeout(() => $("fTitle").focus(), 60);
}
function closeModal() { $("modalOverlay").classList.add("hidden"); editing = null; }

$("addBtn").onclick = () => {
  if (view === "lists") openClModal(null);
  else $("fabChooser").classList.remove("hidden");
};
$("fabTaskBtn").onclick = () => { $("fabChooser").classList.add("hidden"); openModal(null, currentDate); };
$("fabListBtn").onclick = () => { $("fabChooser").classList.add("hidden"); openClModal(null); };
$("fabCancelBtn").onclick = () => $("fabChooser").classList.add("hidden");
$("fabChooser").addEventListener("click", (e) => { if (e.target === e.currentTarget) $("fabChooser").classList.add("hidden"); });
$("cancelBtn").onclick = closeModal;
$("modalOverlay").addEventListener("click", (e) => { if (e.target === e.currentTarget) closeModal(); });

$("taskForm").addEventListener("submit", (e) => {
  e.preventDefault();
  let start = $("fStart").value, end = $("fEnd").value;
  if (end !== "24:00" && timeToMin(end) <= timeToMin(start)) end = minToTime(Math.min(timeToMin(start) + 30, 1440));
  const t = editing || { id: uid(), exceptions: [], done: {} };
  Object.assign(t, {
    title: $("fTitle").value.trim(),
    date: $("fDate").value,
    start, end,
    important: $("fImportant").checked,
    reminder: +$("fReminder").value,
    repeat: $("fRepeat").value,
    weeklyDays: $("fRepeat").value === "weekly" ? selectedWeekdays() : [],
    color: selectedColor(),
    notes: $("fNotes").value.trim(),
  });
  if (!t.title) return;
  upsertTask(t);
  if (t.important) ensureNotifPermission();
  closeModal();
  toast(editing ? "Task updated" : "Task added");
});

/* delete flow (shared by tasks and checklists) */
let deleteCtxDate = null;
$("deleteBtn").onclick = () => {
  if (!editing) return;
  if (editing.repeat && editing.repeat !== "none") {
    pendingDelete = editing;
    deleteCtxDate = currentDate;
    $("deleteChooser").classList.remove("hidden");
  } else {
    removeTask(editing.id);
    closeModal();
    toast("Task deleted");
  }
};
$("delOccBtn").onclick = () => {
  pendingDelete.exceptions = pendingDelete.exceptions || [];
  pendingDelete.exceptions.push(deleteCtxDate || currentDate);
  upsertTask(pendingDelete);
  finishDelete("Removed for this day");
};
$("delAllBtn").onclick = () => { removeTask(pendingDelete.id); finishDelete("All occurrences deleted"); };
$("delCancelBtn").onclick = () => { $("deleteChooser").classList.add("hidden"); pendingDelete = null; };
function finishDelete(msg) {
  $("deleteChooser").classList.add("hidden");
  pendingDelete = null;
  deleteCtxDate = null;
  closeModal();
  closeClModal();
  toast(msg);
}

/* ---------------- notifications ---------------- */
function ensureNotifPermission() {
  if (!("Notification" in window)) { toast("Notifications not supported on this browser"); return; }
  if (Notification.permission === "default") {
    Notification.requestPermission().then((p) => {
      updateNotifBtn();
      toast(p === "granted" ? "🔔 Notifications enabled" : "Notifications blocked — enable in browser settings");
    });
  }
  updateNotifBtn();
}
function updateNotifBtn() {
  $("notifBtn").classList.toggle("on", "Notification" in window && Notification.permission === "granted");
}
$("notifBtn").onclick = () => {
  if (!("Notification" in window)) { toast("Notifications not supported on this browser"); return; }
  if (Notification.permission === "granted") toast("🔔 Notifications are on. Important tasks will alert you.");
  else if (Notification.permission === "denied") toast("Blocked — allow notifications for this site in browser settings.");
  else ensureNotifPermission();
};

function getNotified() {
  try { return JSON.parse(localStorage.getItem(NOTIFIED_KEY)) || {}; } catch { return {}; }
}
function checkReminders() {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const ds = todayStr();
  const notified = getNotified();
  // prune old entries
  for (const k in notified) if (!k.startsWith(ds)) delete notified[k];

  for (const t of tasksOn(ds)) {
    if (!t.important) continue;
    if (t.kind === "list") {
      const p = listProgress(t, ds);
      if (p.total > 0 && p.done === p.total) continue;   // fully ticked → no reminder
    } else if (t.done && t.done[ds]) continue;
    const fireAt = timeToMin(t.start) - (t.reminder || 0);
    const key = `${ds}|${t.id}`;
    // fire within a 10-min window so a reopened app still catches it
    if (nowMin >= fireAt && nowMin <= fireAt + 10 && !notified[key]) {
      notified[key] = 1;
      showNotification(t);
    }
  }
  localStorage.setItem(NOTIFIED_KEY, JSON.stringify(notified));
}
async function showNotification(t) {
  let extra = t.notes || "";
  if (t.kind === "list") {
    const p = listProgress(t, todayStr());
    extra = `${p.total - p.done} item${p.total - p.done === 1 ? "" : "s"} to tick off`;
  }
  const body = `${fmtTime12(t.start)} – ${fmtTime12(t.end)}${extra ? "\n" + extra : ""}`;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (reg) { await reg.showNotification("⭐ " + t.title, { body, icon: "icon-192.png", badge: "icon-192.png", tag: t.id, vibrate: [200, 100, 200] }); return; }
  } catch { /* fall through */ }
  try { new Notification("⭐ " + t.title, { body, icon: "icon-192.png" }); } catch { /* unsupported */ }
}

/* ---------------- sync panel ---------------- */
function renderSyncPanel() {
  const body = $("syncBody");
  if (!window.FIREBASE_CONFIG) {
    body.innerHTML = `<p class="muted">Cloud sync is not set up yet. Your tasks are saved on this device and work offline.
      Once a Firebase project is connected, you can sign in with Google here and your timetable will sync
      between your phone and laptop automatically.</p>`;
    return;
  }
  if (!window.Sync || !Sync.ready) {
    body.innerHTML = `<p class="muted">Connecting to sync service…</p>`;
    return;
  }
  if (Sync.user) {
    body.innerHTML = `<div class="sync-status">
        ${Sync.user.photoURL ? `<img class="sync-avatar" src="${Sync.user.photoURL}" alt="">` : ""}
        <div><b>${esc(Sync.user.displayName || Sync.user.email)}</b><br>
        <span class="muted">Synced ✓ — changes appear on all your devices.</span></div>
      </div>
      <button id="signOutBtn" class="btn">Sign out</button>`;
    $("signOutBtn").onclick = () => Sync.signOut();
  } else {
    body.innerHTML = `<p class="muted">Sign in with Google to sync your timetable between phone and laptop.</p>
      <button id="signInBtn" class="btn primary">Sign in with Google</button>`;
    $("signInBtn").onclick = () => Sync.signIn();
  }
}
$("syncBtn").onclick = () => { renderSyncPanel(); $("syncOverlay").classList.remove("hidden"); };
$("syncCloseBtn").onclick = () => $("syncOverlay").classList.add("hidden");
$("syncOverlay").addEventListener("click", (e) => { if (e.target === e.currentTarget) $("syncOverlay").classList.add("hidden"); });

/* ---------------- checklists ---------------- */
/* a checklist shares the task shape plus:
   kind:'list', items:[{id,text}], ticks:{ [date or 'any']: {itemId:true} }
   date:null → "anytime" list (no time limit) */

function tickKey(t, dateStr) { return t.date ? dateStr : "any"; }
function listProgress(t, dateStr) {
  const ticks = (t.ticks && t.ticks[tickKey(t, dateStr)]) || {};
  const items = t.items || [];
  return { done: items.filter((i) => ticks[i.id]).length, total: items.length };
}
function toggleTick(t, dateStr, itemId) {
  const key = tickKey(t, dateStr);
  t.ticks = t.ticks || {};
  t.ticks[key] = t.ticks[key] || {};
  if (t.ticks[key][itemId]) delete t.ticks[key][itemId];
  else t.ticks[key][itemId] = true;
  upsertTask(t);
}
function nextOccurrenceStr(t) {
  if (!t.date) return null;
  const d = new Date();
  for (let i = 0; i < 400; i++) {
    const ds = dateToStr(d);
    if (occursOn(t, ds)) return ds;
    d.setDate(d.getDate() + 1);
  }
  return t.date;
}
function scheduleLabel(t) {
  if (!t.date) return "Anytime";
  const time = fmtTime12(t.start);
  const anchor = strToDate(t.date);
  switch (t.repeat) {
    case "daily": return `Daily · ${time}`;
    case "weekdays": return `Weekdays · ${time}`;
    case "weekly": {
      const names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
      const days = (t.weeklyDays && t.weeklyDays.length ? t.weeklyDays : [anchor.getDay()]).map((d) => names[d]).join(", ");
      return `Weekly (${days}) · ${time}`;
    }
    case "monthly": return `Monthly (day ${anchor.getDate()}) · ${time}`;
    default: return `${anchor.toLocaleDateString(undefined, { month: "short", day: "numeric" })} · ${time}`;
  }
}

/* ----- Lists tab ----- */
function renderLists() {
  const all = Object.values(tasks).filter((t) => t.kind === "list" && !t.deleted);
  const anytime = all.filter((t) => !t.date).sort((a, b) => a.title.localeCompare(b.title));
  const scheduled = all.filter((t) => t.date).sort((a, b) =>
    (nextOccurrenceStr(a) + a.start).localeCompare(nextOccurrenceStr(b) + b.start));

  const card = (t) => {
    const key = t.date ? (nextOccurrenceStr(t) || t.date) : "any";
    const dateForTicks = key === "any" ? null : key;
    const p = listProgress(t, dateForTicks);
    const full = p.total > 0 && p.done === p.total;
    const ticks = (t.ticks && t.ticks[key]) || {};
    let sub = scheduleLabel(t);
    if (t.date) {
      const next = nextOccurrenceStr(t);
      if (next === todayStr()) sub += " · ticking today";
      else if (next) sub += ` · next: ${strToDate(next).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}`;
    }
    return `<div class="list-card" data-id="${t.id}" data-key="${key}">
      <div class="list-head">
        <span class="agenda-color" style="background:${t.color || COLORS[0]}"></span>
        <div class="list-info"><b>${t.important ? "⭐ " : ""}${esc(t.title)}</b>
          <div class="list-sub">${sub}</div></div>
        <span class="list-prog ${full ? "full" : ""}">${p.done}/${p.total}</span>
        <button class="list-act" data-edit title="Edit">✏️</button>
        <button class="list-act" data-del title="Delete">🗑️</button>
      </div>
      <div class="tick-list">${(t.items || []).map((i) =>
        `<label class="tick-item ${ticks[i.id] ? "on" : ""}">
           <input type="checkbox" data-item="${i.id}" ${ticks[i.id] ? "checked" : ""}>
           <span>${esc(i.text)}</span></label>`).join("")}</div>
      <form class="add-item-form" data-addform>
        <input type="text" placeholder="Add item…" maxlength="100" autocomplete="off">
        <button type="submit">＋</button>
      </form>
    </div>`;
  };

  $("listsContainer").innerHTML = all.length
    ? (anytime.length ? `<div class="lists-section-title">🗒 Anytime</div>` + anytime.map(card).join("") : "") +
      (scheduled.length ? `<div class="lists-section-title">📅 Scheduled</div>` + scheduled.map(card).join("") : "")
    : `<div class="empty-lists"><div class="big">☑️</div><p>No checklists yet.<br>Tap ＋ to create one — with a date &amp; time, repeating, or just a free list.</p></div>`;
}

$("listsContainer").addEventListener("change", (e) => {
  const box = e.target.closest("input[data-item]");
  if (!box) return;
  const cardEl = box.closest(".list-card");
  const t = tasks[cardEl.dataset.id];
  toggleTick(t, cardEl.dataset.key === "any" ? null : cardEl.dataset.key, box.dataset.item);
});
$("listsContainer").addEventListener("click", (e) => {
  const cardEl = e.target.closest(".list-card");
  if (!cardEl) return;
  const t = tasks[cardEl.dataset.id];
  if (e.target.closest("[data-edit]")) openClModal(t);
  else if (e.target.closest("[data-del]")) {
    if (confirm(`Delete checklist "${t.title}"?`)) { removeTask(t.id); toast("Checklist deleted"); }
  }
});
$("listsContainer").addEventListener("submit", (e) => {
  const form = e.target.closest("[data-addform]");
  if (!form) return;
  e.preventDefault();
  const input = form.querySelector("input");
  const text = input.value.trim();
  if (!text) return;
  const t = tasks[form.closest(".list-card").dataset.id];
  t.items = t.items || [];
  t.items.push({ id: uid(), text });
  input.value = "";
  upsertTask(t);
});

/* ----- checklist modal ----- */
let clEditing = null;

function clItemRow(item) {
  const iid = item ? item.id : uid();
  return `<div class="item-row" data-iid="${iid}">
    <input type="text" value="${item ? escA(item.text) : ""}" maxlength="100" placeholder="Item…" autocomplete="off">
    <button type="button" class="row-del" title="Remove">✕</button></div>`;
}

function openClModal(t) {
  clEditing = t || null;
  $("clModalTitle").textContent = t ? "Edit checklist" : "New checklist";
  $("clDeleteBtn").classList.toggle("hidden", !t);
  $("clName").value = t ? t.title : "";
  $("clItems").innerHTML = (t && t.items && t.items.length ? t.items : [null, null, null]).map(clItemRow).join("");
  const scheduled = !!(t && t.date);
  $("clScheduled").checked = scheduled;
  $("clSchedFields").classList.toggle("hidden", !scheduled);
  $("clDate").value = t && t.date ? t.date : currentDate;
  $("clStart").value = t && t.start ? t.start : "08:00";
  $("clEnd").value = t && t.end ? t.end : "08:30";
  $("clImportant").checked = t ? !!t.important : false;
  $("clReminder").value = t ? String(t.reminder ?? 5) : "5";
  $("clRepeat").value = t ? (t.repeat || "none") : "none";
  $("clWeeklyField").classList.toggle("hidden", $("clRepeat").value !== "weekly");
  $("clDayChips").querySelectorAll("button").forEach((b) =>
    b.classList.toggle("on", !!(t && t.weeklyDays && t.weeklyDays.includes(+b.dataset.d))));
  $("clColorChips").querySelectorAll("button").forEach((x) =>
    x.classList.toggle("on", x.dataset.c === ((t && t.color) || COLORS[0])));
  $("clOverlay").classList.remove("hidden");
  if (!t) setTimeout(() => $("clName").focus(), 60);
}
function closeClModal() { $("clOverlay").classList.add("hidden"); clEditing = null; }

$("clAddItem").onclick = () => {
  $("clItems").insertAdjacentHTML("beforeend", clItemRow(null));
  const rows = $("clItems").querySelectorAll(".item-row input");
  rows[rows.length - 1].focus();
};
$("clItems").addEventListener("click", (e) => {
  const del = e.target.closest(".row-del");
  if (del) del.closest(".item-row").remove();
});
$("clScheduled").addEventListener("change", () => {
  $("clSchedFields").classList.toggle("hidden", !$("clScheduled").checked);
});
$("clRepeat").addEventListener("change", () => {
  $("clWeeklyField").classList.toggle("hidden", $("clRepeat").value !== "weekly");
});
$("clDayChips").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (b) b.classList.toggle("on");
});
$("clCancelBtn").onclick = closeClModal;
$("clOverlay").addEventListener("click", (e) => { if (e.target === e.currentTarget) closeClModal(); });

$("clForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const items = [...$("clItems").querySelectorAll(".item-row")]
    .map((row) => ({ id: row.dataset.iid, text: row.querySelector("input").value.trim() }))
    .filter((i) => i.text);
  if (!items.length) { toast("Add at least one item"); return; }
  const scheduled = $("clScheduled").checked;
  if (scheduled && !$("clDate").value) { toast("Pick a date"); return; }

  const t = clEditing || { id: uid(), kind: "list", exceptions: [], ticks: {} };
  t.kind = "list";
  t.title = $("clName").value.trim();
  t.items = items;
  const on = $("clColorChips").querySelector("button.on");
  t.color = on ? on.dataset.c : COLORS[0];
  if (scheduled) {
    let start = $("clStart").value, end = $("clEnd").value;
    if (end !== "24:00" && timeToMin(end) <= timeToMin(start)) end = minToTime(Math.min(timeToMin(start) + 30, 1440));
    t.date = $("clDate").value;
    t.start = start; t.end = end;
    t.important = $("clImportant").checked;
    t.reminder = +$("clReminder").value;
    t.repeat = $("clRepeat").value;
    t.weeklyDays = t.repeat === "weekly"
      ? [...$("clDayChips").querySelectorAll("button.on")].map((b) => +b.dataset.d) : [];
  } else {
    t.date = null; t.start = null; t.end = null;
    t.important = false; t.repeat = "none"; t.weeklyDays = [];
  }
  if (!t.title) return;
  upsertTask(t);
  if (t.important) ensureNotifPermission();
  closeClModal();
  toast(clEditing ? "Checklist updated" : "Checklist added");
});

$("clDeleteBtn").onclick = () => {
  if (!clEditing) return;
  if (clEditing.date && clEditing.repeat && clEditing.repeat !== "none") {
    pendingDelete = clEditing;
    deleteCtxDate = (tickCtx && tickCtx.date) || currentDate;
    $("deleteChooser").classList.remove("hidden");
  } else {
    removeTask(clEditing.id);
    closeClModal();
    toast("Checklist deleted");
  }
};

/* ----- tick-off panel (from day grid / agenda) ----- */
let tickCtx = null;   // { id, date }

function openTickPanel(t, dateStr) {
  tickCtx = { id: t.id, date: t.date ? dateStr : null };
  renderTickPanel();
  $("tickOverlay").classList.remove("hidden");
}
function renderTickPanel() {
  if (!tickCtx) return;
  const t = tasks[tickCtx.id];
  if (!t || t.deleted) { $("tickOverlay").classList.add("hidden"); tickCtx = null; return; }
  const p = listProgress(t, tickCtx.date);
  const ticks = (t.ticks && t.ticks[tickKey(t, tickCtx.date)]) || {};
  $("tickTitle").textContent = `☑️ ${t.title} (${p.done}/${p.total})`;
  $("tickSub").textContent = tickCtx.date
    ? `${strToDate(tickCtx.date).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })} · ${fmtTime12(t.start)} – ${fmtTime12(t.end)}${t.repeat !== "none" ? " · repeats" : ""}`
    : "Anytime list";
  $("tickItems").innerHTML = (t.items || []).map((i) =>
    `<label class="tick-item ${ticks[i.id] ? "on" : ""}">
       <input type="checkbox" data-item="${i.id}" ${ticks[i.id] ? "checked" : ""}>
       <span>${esc(i.text)}</span></label>`).join("");
}
$("tickItems").addEventListener("change", (e) => {
  const box = e.target.closest("input[data-item]");
  if (!box || !tickCtx) return;
  toggleTick(tasks[tickCtx.id], tickCtx.date, box.dataset.item);
  renderTickPanel();
});
$("tickEditBtn").onclick = () => {
  const t = tickCtx && tasks[tickCtx.id];
  $("tickOverlay").classList.add("hidden");
  if (t) openClModal(t);
};
$("tickCloseBtn").onclick = () => { $("tickOverlay").classList.add("hidden"); tickCtx = null; };
$("tickOverlay").addEventListener("click", (e) => { if (e.target === e.currentTarget) { $("tickOverlay").classList.add("hidden"); tickCtx = null; } });

function buildClColorChips() {
  $("clColorChips").innerHTML = COLORS.map((c) =>
    `<button type="button" data-c="${c}" style="background:${c}"></button>`).join("");
  $("clColorChips").addEventListener("click", (e) => {
    const b = e.target.closest("[data-c]");
    if (!b) return;
    $("clColorChips").querySelectorAll("button").forEach((x) => x.classList.remove("on"));
    b.classList.add("on");
  });
}

/* ---------------- toast ---------------- */
let toastTimer;
function toast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 2600);
}

/* ---------------- firebase sync module ---------------- */
window.Sync = { ready: false, user: null, push: () => {}, signIn: () => {}, signOut: () => {} };

async function initFirebase() {
  if (!window.FIREBASE_CONFIG) return;
  try {
    const [{ initializeApp }, authMod, fsMod] = await Promise.all([
      import("https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js"),
      import("https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js"),
      import("https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js"),
    ]);
    const app = initializeApp(window.FIREBASE_CONFIG);
    const auth = authMod.getAuth(app);
    const db = fsMod.getFirestore(app);
    let unsub = null;

    Sync.ready = true;
    Sync.signIn = async () => {
      try { await authMod.signInWithPopup(auth, new authMod.GoogleAuthProvider()); }
      catch (e) {
        if (String(e.code).includes("popup")) await authMod.signInWithRedirect(auth, new authMod.GoogleAuthProvider());
        else toast("Sign-in failed: " + (e.code || e.message));
      }
    };
    Sync.signOut = () => authMod.signOut(auth);
    Sync.push = (t) => {
      if (!Sync.user) return;
      fsMod.setDoc(fsMod.doc(db, "users", Sync.user.uid, "tasks", t.id), t).catch(() => {});
    };

    authMod.onAuthStateChanged(auth, (user) => {
      Sync.user = user;
      if (unsub) { unsub(); unsub = null; }
      if (user) {
        const col = fsMod.collection(db, "users", user.uid, "tasks");
        unsub = fsMod.onSnapshot(col, (snap) => {
          mergeRemote(snap.docs.map((d) => d.data()));
        });
        toast("☁️ Synced as " + (user.displayName || user.email));
      }
      renderSyncPanel();
    });
    authMod.getRedirectResult(auth).catch(() => {});
  } catch (e) {
    console.warn("Firebase init failed", e);
  }
}

/* ---------------- init ---------------- */
loadLocal();
buildTimeSelects();
buildColorChips();
buildClColorChips();
setView("day");
scrollToRelevant();
updateNotifBtn();
initFirebase();

checkReminders();
setInterval(checkReminders, 20000);
setInterval(() => { if (view === "day") renderDay(); }, 60000); // keep now-line fresh
document.addEventListener("visibilitychange", () => { if (!document.hidden) { render(); checkReminders(); } });

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));
}
