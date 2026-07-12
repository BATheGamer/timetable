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
function saveLocal() {
  try { localStorage.setItem(TASKS_KEY, JSON.stringify(tasks)); }
  catch { toast("⚠️ Device storage is full — old journal photos may not save locally (cloud sync still works)."); }
}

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
  if (t.kind === "goal" || t.kind === "journal") return false;  // never on the time grid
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

  // motivational goal banner (today only)
  const banner = $("allDayBanner");
  const bg = bannerGoal();
  if (bg && currentDate === todayStr()) {
    const st = goalStreak(bg);
    banner.innerHTML = `<span>🎯</span><span><b>${esc(bg.title)}</b> · ${dailyQuote(bg)}</span>` +
      `<span class="spacer"></span>${st > 0 ? `<span class="banner-streak">🔥 ${st}</span>` : ""}`;
    banner.classList.remove("hidden");
    banner.onclick = () => openGoal(bg.id);
  } else banner.classList.add("hidden");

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
  const goalDue = {};
  for (const g of allGoals()) if (!g.completed) goalDue[g.due] = g.emoji || "🎯";
  let html = "";
  for (let i = 0; i < 42; i++) {
    const d = new Date(y, m, 1 - startDow + i);
    const ds = dateToStr(d);
    const inMonth = d.getMonth() === m;
    const dayTasks = tasksOn(ds);
    const dots = dayTasks.slice(0, 6).map((t) =>
      `<span class="m-dot ${t.important ? "important" : ""}" style="background:${t.color || COLORS[0]}"></span>`).join("");
    html += `<div class="m-cell ${inMonth ? "" : "other"} ${ds === today ? "today" : ""} ${ds === currentDate ? "selected" : ""}" data-date="${ds}">
      <span class="m-num">${d.getDate()}${goalDue[ds] ? " 🎯" : ""}</span><span class="m-dots">${dots}</span></div>`;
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
  if (view === "lists" || view === "goals") return;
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
  else if (view === "lists") renderLists();
  else renderGoals();
  if (!$("goalDetail").classList.contains("hidden")) renderGoalDetail();
}

function setView(v) {
  view = v;
  for (const [tab, name] of [["dayTab", "day"], ["monthTab", "month"], ["listsTab", "lists"], ["goalsTab", "goals"]])
    $(tab).classList.toggle("active", v === name);
  $("dayView").classList.toggle("hidden", v !== "day");
  $("monthView").classList.toggle("hidden", v !== "month");
  $("listsView").classList.toggle("hidden", v !== "lists");
  $("goalsView").classList.toggle("hidden", v !== "goals");
  document.querySelector(".nav-row").classList.toggle("hidden", v === "lists" || v === "goals");
  render();
  if (v === "day") scrollToRelevant();
}

$("dayTab").onclick = () => setView("day");
$("monthTab").onclick = () => { monthCursor = strToDate(currentDate); setView("month"); };
$("listsTab").onclick = () => setView("lists");
$("goalsTab").onclick = () => setView("goals");
$("prevBtn").onclick = () => nav(-1);
$("nextBtn").onclick = () => nav(1);
$("todayBtn").onclick = () => { currentDate = todayStr(); monthCursor = new Date(); render(); if (view === "day") scrollToRelevant(); };
$("dateLabel").onclick = () => { if (view === "month") { currentDate = dateToStr(new Date(monthCursor.getFullYear(), monthCursor.getMonth(), 1)); setView("day"); } };

function nav(dir) {
  if (view === "lists" || view === "goals") return;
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
  else if (view === "goals") openGoalModal(null);
  else $("fabChooser").classList.remove("hidden");
};
$("fabTaskBtn").onclick = () => { $("fabChooser").classList.add("hidden"); openModal(null, currentDate); };
$("fabListBtn").onclick = () => { $("fabChooser").classList.add("hidden"); openClModal(null); };
$("fabGoalBtn").onclick = () => { $("fabChooser").classList.add("hidden"); openGoalModal(null); };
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

/* ================= GOALS ================= */
/* goal:    { id, kind:'goal', title, why, emoji, color, due, created,
              milestones:[{id,text,done,doneDate}], daily:[{id,text}],
              dailyTicks:{date:{itemId:true}}, sessions:[{d,m}], stars,
              completed, completedDate, updatedAt, deleted }
   journal: { id, kind:'journal', goalId, date, text, photo, milestone,
              updatedAt, deleted } */

const GOAL_EMOJIS = ["🎯", "📚", "💪", "🏃", "🎨", "🎸", "💻", "🌟", "🧠", "💰"];
const BADGES = [
  { n: 1, label: "🌱 First Step" },
  { n: 5, label: "🌟 Getting Steady" },
  { n: 10, label: "🔥 On Fire" },
  { n: 25, label: "🚀 Unstoppable" },
  { n: 50, label: "👑 Legend" },
];
const Q_GENERAL = [
  "Small steps every day add up to big results.",
  "Discipline is choosing what you want most over what you want now.",
  "Future you is watching — make them proud.",
  "You don't have to be perfect, just consistent.",
  "One focused hour beats a distracted day.",
  "Progress, not perfection.",
  "The best time to start was yesterday. The next best is right now.",
  "Little by little, a little becomes a lot.",
  "Show up today. That's the whole secret.",
  "Your goal doesn't care about your mood — it cares about your minutes.",
];
const Q_START = [
  "Every expert was once a beginner. Begin. 🌱",
  "The first milestone is the bravest one.",
  "Plant today, harvest later.",
];
const Q_NEAR = [
  "Final stretch — every minute counts now! 🏁",
  "So close. Finish strong.",
  "Deadline's near: do the thing that moves the needle most.",
  "Pressure makes diamonds — you've got this. 💎",
];
const Q_HIGH = [
  "Look how far you've come — the summit is in sight! ⛰️",
  "You're past the hardest part. Keep rolling.",
  "Momentum is on your side — ride it home.",
];
const Q_SESSION = [
  "Session done — that's real progress banked! 💪",
  "Another brick in the wall of your success.",
  "Focus complete. Your streak thanks you. 🔥",
  "That was you, choosing your future. Nice.",
  "Deep work done — treat yourself to a stretch.",
];
const Q_MILESTONE = [
  "MILESTONE SMASHED! You're unstoppable!",
  "Another checkpoint conquered — celebrate it!",
  "Boom! One step closer to the finish line!",
  "That's how goals get crushed — one milestone at a time!",
];

function hashPick(arr, seed) {
  let h = 0;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return arr[h % arr.length];
}
function allGoals() {
  return Object.values(tasks).filter((t) => t.kind === "goal" && !t.deleted);
}
function journalFor(goalId) {
  return Object.values(tasks)
    .filter((t) => t.kind === "journal" && !t.deleted && t.goalId === goalId)
    .sort((a, b) => a.date.localeCompare(b.date) || (a.updatedAt || 0) - (b.updatedAt || 0));
}
function goalProgress(g) {
  const total = (g.milestones || []).length;
  const done = (g.milestones || []).filter((m) => m.done).length;
  return { done, total, pct: g.completed ? 100 : total ? Math.round((done / total) * 100) : 0 };
}
function daysLeft(g) {
  return Math.ceil((strToDate(g.due) - strToDate(todayStr())) / 864e5);
}
function itemsDueOn(g, dateStr) {
  const dow = strToDate(dateStr).getDay();
  return (g.daily || [])
    .filter((i) => !i.days || !i.days.length || i.days.includes(dow))
    .concat((g.planned || {})[dateStr] || []);
}
function goalActiveDates(g) {
  const set = new Set();
  for (const s of g.sessions || []) set.add(s.d);
  const dates = new Set([...Object.keys(g.dailyTicks || {}), ...Object.keys(g.planned || {})]);
  for (const d of dates) {
    const items = itemsDueOn(g, d);
    const ticks = (g.dailyTicks || {})[d] || {};
    if (items.length && items.every((i) => ticks[i.id])) set.add(d);
  }
  for (const m of g.milestones || []) if (m.done && m.doneDate) set.add(m.doneDate);
  for (const j of journalFor(g.id)) set.add(j.date);
  return set;
}
function goalStreak(g) {
  const set = goalActiveDates(g);
  let streak = 0;
  const d = new Date();
  if (!set.has(dateToStr(d))) d.setDate(d.getDate() - 1);   // today not done yet ≠ broken
  while (set.has(dateToStr(d))) { streak++; d.setDate(d.getDate() - 1); }
  return streak;
}
function totalFocusMin(g) { return (g.sessions || []).reduce((a, s) => a + s.m, 0); }
function bannerGoal() {
  const active = allGoals().filter((g) => !g.completed).sort((a, b) => a.due.localeCompare(b.due));
  return active[0] || null;
}
function dailyQuote(g) {
  const p = goalProgress(g);
  const dl = daysLeft(g);
  let pool = Q_GENERAL.concat(Q_GENERAL);   // weight general higher
  if (dl <= 7 && dl >= 0) pool = Q_NEAR;
  else if (p.pct >= 70) pool = Q_HIGH;
  else if (p.pct < 20) pool = Q_START.concat(Q_GENERAL);
  return hashPick(pool, g.id + todayStr());
}
function dueLabel(g) {
  const dl = daysLeft(g);
  if (g.completed) return `🏆 Completed ${g.completedDate ? strToDate(g.completedDate).toLocaleDateString() : ""}`;
  if (dl > 1) return `${dl} days left`;
  if (dl === 1) return "Due tomorrow!";
  if (dl === 0) return "Due TODAY!";
  return `${-dl} day${dl === -1 ? "" : "s"} overdue`;
}

/* ----- Goals tab ----- */
function renderGoals() {
  const goals = allGoals();
  const active = goals.filter((g) => !g.completed).sort((a, b) => a.due.localeCompare(b.due));
  const done = goals.filter((g) => g.completed).sort((a, b) => (b.completedDate || "").localeCompare(a.completedDate || ""));

  const card = (g) => {
    const p = goalProgress(g);
    const st = goalStreak(g);
    const dl = daysLeft(g);
    return `<div class="goal-card ${g.completed ? "done-goal" : ""}" data-id="${g.id}" style="border-left-color:${g.color || COLORS[0]}">
      <div class="g-head">
        <span class="g-emoji">${g.emoji || "🎯"}</span>
        <div class="g-titlebox"><b>${esc(g.title)}</b>
          <div class="g-due ${!g.completed && dl <= 3 ? "urgent" : ""}">${dueLabel(g)}</div></div>
        <div class="g-stats"><span>⭐ ${g.stars || 0}</span>${st > 0 ? `<span>🔥 ${st}</span>` : ""}</div>
      </div>
      <div class="g-bar"><div class="g-fill" style="width:${p.pct}%;background:${g.color || COLORS[0]}"></div></div>
      <div class="g-pct">${p.done}/${p.total} milestones · ${p.pct}%</div>
    </div>`;
  };

  $("goalsContainer").innerHTML = goals.length
    ? (active.length ? active.map(card).join("") : "") +
      (done.length ? `<div class="lists-section-title">🏆 Completed</div>` + done.map(card).join("") : "")
    : `<div class="empty-lists"><div class="big">🎯</div><p>No goals yet.<br>Tap ＋ to set a goal with a due date, milestones and a daily plan.</p></div>`;
}
$("goalsContainer").addEventListener("click", (e) => {
  const card = e.target.closest(".goal-card");
  if (card) openGoal(card.dataset.id);
});

/* ----- goal detail ----- */
let currentGoalId = null;
let gdPlanDate = null;

function openGoal(id) {
  currentGoalId = id;
  const t = new Date(); t.setDate(t.getDate() + 1);
  gdPlanDate = dateToStr(t);   // planner defaults to tomorrow
  renderGoalDetail();
  $("goalDetail").classList.remove("hidden");
}
function closeGoal() { $("goalDetail").classList.add("hidden"); currentGoalId = null; }
$("gdBack").onclick = closeGoal;
$("gdEdit").onclick = () => { const g = tasks[currentGoalId]; if (g) openGoalModal(g); };

function ringSvg(pct, color) {
  const r = 36, c = 2 * Math.PI * r;
  return `<svg width="84" height="84" viewBox="0 0 84 84">
    <circle cx="42" cy="42" r="${r}" fill="none" stroke="var(--line)" stroke-width="8"/>
    <circle cx="42" cy="42" r="${r}" fill="none" stroke="${color}" stroke-width="8"
      stroke-linecap="round" stroke-dasharray="${c}" stroke-dashoffset="${c * (1 - pct / 100)}"/>
  </svg><div class="pct">${pct}%</div>`;
}

function renderGoalDetail() {
  const g = tasks[currentGoalId];
  if (!g || g.deleted) { closeGoal(); return; }
  const p = goalProgress(g);
  const st = goalStreak(g);
  const today = todayStr();
  const ticks = (g.dailyTicks || {})[today] || {};
  const sessions = (g.sessions || []).length;
  const entries = journalFor(g.id);
  const color = g.color || COLORS[0];
  const allMsDone = p.total > 0 && p.done === p.total;
  const badges = BADGES.map((b) =>
    `<span class="badge ${sessions >= b.n ? "" : "locked"}" title="${b.n} sessions">${b.label}</span>`).join("");

  const timerHtml = g.completed ? "" : `
  <div class="gd-section">
    <h3>⏱ Focus <span class="spacer"></span><small class="muted">${sessions} sessions · ${Math.round(totalFocusMin(g) / 60 * 10) / 10}h</small></h3>
    <div class="timer-modes">
      <button data-tmode="count" class="${tprefs.mode === "count" ? "on" : ""}">Timer</button>
      <button data-tmode="watch" class="${tprefs.mode === "watch" ? "on" : ""}">Stopwatch</button>
    </div>
    ${tprefs.mode === "count" ? `<div class="dur-chips">${[15, 25, 45, 60].map((d) =>
      `<button data-dur="${d}" class="${tprefs.dur === d ? "on" : ""}">${d}m</button>`).join("")}</div>` : ""}
    <div id="tmDisplay" class="timer-display ${timerFor(g.id) ? "running" : ""}">${timerDisplayText(g.id)}</div>
    <div class="timer-actions">
      ${timerFor(g.id)
        ? (timer.mode === "count"
          ? `<button class="btn danger" data-act="tgiveup">Give up</button>`
          : `<button class="btn primary" data-act="tfinish">✅ Finish session</button><button class="btn ghost" data-act="tcancel">Discard</button>`)
        : `<button class="btn primary" data-act="tstart">▶ Start focus session</button>`}
    </div>
  </div>`;

  $("gdBody").innerHTML = `
  <div class="gd-hero">
    <div class="big">${g.emoji || "🎯"}</div>
    <h2>${esc(g.title)}</h2>
    ${g.why ? `<div class="gd-why">"${esc(g.why)}"</div>` : ""}
  </div>
  <div class="gd-quote">💬 ${dailyQuote(g)}</div>

  <div class="gd-section">
    <h3>📈 Progress <span class="spacer"></span><small class="${daysLeft(g) <= 3 && !g.completed ? "g-due urgent" : "muted"}">${dueLabel(g)}</small></h3>
    <div class="gd-progress-row">
      <div class="gd-ring">${ringSvg(p.pct, color)}</div>
      <div class="gd-progress-info">
        <b>${p.done} of ${p.total}</b> milestones done<br>
        🔥 <b>${st}</b> day streak · ⭐ <b>${g.stars || 0}</b> stars<br>
        ⏱ <b>${sessions}</b> focus sessions
      </div>
    </div>
    <div class="badge-row">${badges}</div>
    ${allMsDone && !g.completed ? `<button class="btn primary" style="width:100%;margin-top:12px" data-act="complete">🏆 Mark goal complete!</button>` : ""}
    ${g.completed ? `<button class="btn primary" style="width:100%;margin-top:12px" data-act="booklet">📖 Open your booklet</button>` : ""}
  </div>

  ${timerHtml}

  <div class="gd-section">
    <h3>🚩 Milestones</h3>
    ${(g.milestones || []).map((m) =>
      `<label class="ms-item ${m.done ? "on" : ""}">
        <input type="checkbox" data-ms="${m.id}" ${m.done ? "checked" : ""} ${g.completed ? "disabled" : ""}>
        <span>${esc(m.text)}</span>
        ${m.done && m.doneDate ? `<span class="ms-date">${strToDate(m.doneDate).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</span>` : ""}
      </label>`).join("") || `<p class="muted">No milestones — edit the goal to add checkpoints.</p>`}
  </div>

  ${(() => {
    if (g.completed) return "";
    const todayItems = itemsDueOn(g, today);
    const plannedIds = new Set(((g.planned || {})[today] || []).map((i) => i.id));
    const todaySection = todayItems.length ? `<div class="gd-section">
      <h3>📋 Today's plan <span class="spacer"></span><small class="muted">${todayItems.filter((i) => ticks[i.id]).length}/${todayItems.length}</small></h3>
      ${todayItems.map((i) =>
        `<label class="ms-item ${ticks[i.id] ? "on" : ""}">
          <input type="checkbox" data-daily="${i.id}" ${ticks[i.id] ? "checked" : ""}>
          <span>${plannedIds.has(i.id) ? "📌 " : ""}${esc(i.text)}</span></label>`).join("")}
    </div>` : "";

    // day planner: different tasks for different days
    if (!gdPlanDate || gdPlanDate < today) gdPlanDate = today;
    const chips = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(); d.setDate(d.getDate() + i);
      const ds = dateToStr(d);
      const label = i === 0 ? "Today" : i === 1 ? "Tmrw" : d.toLocaleDateString(undefined, { weekday: "short" });
      const has = ((g.planned || {})[ds] || []).length > 0;
      chips.push(`<button data-plandate="${ds}" class="${ds === gdPlanDate ? "on" : ""}">${label}${has ? " •" : ""}</button>`);
    }
    const sel = (g.planned || {})[gdPlanDate] || [];
    const selLabel = strToDate(gdPlanDate).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
    return todaySection + `<div class="gd-section">
      <h3>🗓 Plan specific days <span class="spacer"></span><small class="muted">extra tasks per day</small></h3>
      <div class="plan-chips">${chips.join("")}<input type="date" id="planDatePick" value="${gdPlanDate}" min="${today}"></div>
      ${sel.length ? sel.map((i) =>
        `<div class="plan-item">📌 <span>${esc(i.text)}</span><button class="row-del" data-plandel="${i.id}">✕</button></div>`).join("")
        : `<p class="muted" style="font-size:0.82rem">Nothing planned for ${selLabel} yet.</p>`}
      ${gdPlanDate === today && sel.length ? `<p class="muted" style="font-size:0.75rem">These also appear in Today's plan above. ↑</p>` : ""}
      <form class="add-item-form" data-planadd>
        <input type="text" placeholder="Add task for ${selLabel}…" maxlength="100" autocomplete="off">
        <button type="submit">＋</button>
      </form>
    </div>`;
  })()}

  <div class="gd-section">
    <h3>📔 Journal <span class="spacer"></span>
      <button class="btn small-btn" data-act="booklet">📖 Booklet</button>
      ${g.completed ? "" : `<button class="btn small-btn primary" data-act="addentry">＋ Entry</button>`}
    </h3>
    ${entries.length ? entries.slice().reverse().map((j) =>
      `<div class="j-entry">
        ${j.photo ? `<img class="j-thumb" src="${j.photo}" alt="">` : `<span class="j-thumb" style="display:flex;align-items:center;justify-content:center;background:var(--accent-soft);font-size:1.3rem">📝</span>`}
        <div class="j-entry-body">
          <div class="j-entry-date">${strToDate(j.date).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}</div>
          ${j.milestone ? `<div class="j-ms-tag">🚩 ${esc(j.milestone)}</div>` : ""}
          <div class="j-entry-text">${esc(j.text || "")}</div>
        </div>
      </div>`).join("")
    : `<p class="muted">No entries yet. After a day of work, write what you did — it all becomes your booklet. 📖</p>`}
  </div>`;
}

$("gdBody").addEventListener("change", (e) => {
  const g = tasks[currentGoalId];
  if (!g) return;
  const ms = e.target.closest("input[data-ms]");
  if (ms) {
    const m = (g.milestones || []).find((x) => x.id === ms.dataset.ms);
    if (!m) return;
    m.done = ms.checked;
    m.doneDate = ms.checked ? todayStr() : null;
    upsertTask(g);
    if (ms.checked) {
      confetti();
      celebrate("🚩", "Milestone reached!", hashPick(Q_MILESTONE, m.id + todayStr()), { journalGoal: g, milestone: m.text });
    }
    return;
  }
  const dy = e.target.closest("input[data-daily]");
  if (dy) {
    const today = todayStr();
    g.dailyTicks = g.dailyTicks || {};
    g.dailyTicks[today] = g.dailyTicks[today] || {};
    if (dy.checked) g.dailyTicks[today][dy.dataset.daily] = true;
    else delete g.dailyTicks[today][dy.dataset.daily];
    upsertTask(g);
    if (dy.checked && itemsDueOn(g, today).every((i) => g.dailyTicks[today][i.id])) {
      confetti();
      celebrate("📋", "Today's plan complete!", "Consistency is your superpower — see you tomorrow. 🔥", { journalGoal: g });
    }
    return;
  }
  const dp = e.target.closest("#planDatePick");
  if (dp) return;   // handled on change
});
$("gdBody").addEventListener("input", (e) => {
  if (e.target.id === "planDatePick" && e.target.value) {
    gdPlanDate = e.target.value;
    renderGoalDetail();
  }
});
$("gdBody").addEventListener("submit", (e) => {
  const form = e.target.closest("[data-planadd]");
  if (!form) return;
  e.preventDefault();
  const g = tasks[currentGoalId];
  if (!g) return;
  const input = form.querySelector("input");
  const text = input.value.trim();
  if (!text) return;
  g.planned = g.planned || {};
  g.planned[gdPlanDate] = g.planned[gdPlanDate] || [];
  g.planned[gdPlanDate].push({ id: uid(), text });
  upsertTask(g);
});
$("gdBody").addEventListener("click", (e) => {
  const g = tasks[currentGoalId];
  if (!g) return;
  const mode = e.target.closest("[data-tmode]");
  if (mode && !timer) { tprefs.mode = mode.dataset.tmode; saveTprefs(); renderGoalDetail(); return; }
  const dur = e.target.closest("[data-dur]");
  if (dur && !timer) { tprefs.dur = +dur.dataset.dur; saveTprefs(); renderGoalDetail(); return; }
  const pc = e.target.closest("[data-plandate]");
  if (pc) { gdPlanDate = pc.dataset.plandate; renderGoalDetail(); return; }
  const pd = e.target.closest("[data-plandel]");
  if (pd) {
    g.planned = g.planned || {};
    g.planned[gdPlanDate] = (g.planned[gdPlanDate] || []).filter((i) => i.id !== pd.dataset.plandel);
    if (!g.planned[gdPlanDate].length) delete g.planned[gdPlanDate];
    upsertTask(g);
    return;
  }
  const act = e.target.closest("[data-act]");
  if (!act) return;
  switch (act.dataset.act) {
    case "tstart": startTimer(g.id); break;
    case "tgiveup": endTimer(false); break;
    case "tfinish": endTimer(true); break;
    case "tcancel": clearTimer(); renderGoalDetail(); break;
    case "addentry": openJournalModal(g, {}); break;
    case "booklet": openBooklet(g.id); break;
    case "complete":
      g.completed = true;
      g.completedDate = todayStr();
      upsertTask(g);
      confetti(); confetti();
      celebrate("🏆", "GOAL ACHIEVED!", `"${g.title}" — you actually did it. Your booklet is ready to relive the whole journey. 📖`, { journalGoal: g, milestone: "Goal completed!" });
      break;
  }
});

/* ----- focus timer ----- */
const TIMER_KEY = "tt_timer", TPREF_KEY = "tt_tprefs";
let timer = null;   // { goalId, mode, dur(min), startTs }
let tprefs = { mode: "count", dur: 25 };
try { tprefs = Object.assign(tprefs, JSON.parse(localStorage.getItem(TPREF_KEY)) || {}); } catch { /* defaults */ }
function saveTprefs() { localStorage.setItem(TPREF_KEY, JSON.stringify(tprefs)); }
function timerFor(goalId) { return timer && timer.goalId === goalId ? timer : null; }

function timerDisplayText(goalId) {
  const t = timerFor(goalId);
  if (!t) return tprefs.mode === "count" ? `${pad(tprefs.dur)}:00` : "00:00";
  const el = Math.floor((Date.now() - t.startTs) / 1000);
  const secs = t.mode === "count" ? Math.max(0, t.dur * 60 - el) : el;
  const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), s = secs % 60;
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}
function startTimer(goalId) {
  timer = { goalId, mode: tprefs.mode, dur: tprefs.dur, startTs: Date.now() };
  localStorage.setItem(TIMER_KEY, JSON.stringify(timer));
  renderGoalDetail();
}
function clearTimer() {
  timer = null;
  localStorage.removeItem(TIMER_KEY);
}
function starsFor(mins) { return mins >= 50 ? 4 : mins >= 30 ? 3 : mins >= 15 ? 2 : 1; }
function creditSession(g, mins) {
  g.sessions = g.sessions || [];
  const before = g.sessions.length;
  g.sessions.push({ d: todayStr(), m: mins });
  const earned = starsFor(mins);
  g.stars = (g.stars || 0) + earned;
  upsertTask(g);
  const newBadge = BADGES.find((b) => b.n === before + 1);
  confetti();
  celebrate("⏱", `+${earned} star${earned > 1 ? "s" : ""}! (${mins} min focused)`,
    hashPick(Q_SESSION, g.id + String(Date.now())),
    { reward: `⭐ ${g.stars} total${newBadge ? ` · badge unlocked: ${newBadge.label}!` : ""}` });
}
function endTimer(finished) {
  if (!timer) return;
  const g = tasks[timer.goalId];
  const mins = Math.floor((Date.now() - timer.startTs) / 60000);
  clearTimer();
  if (!g) { render(); return; }
  if (mins >= 5) creditSession(g, mins);
  else toast(finished ? "Sessions under 5 minutes don't count — go a little longer!" : "Session discarded. Next one's the real one. 💪");
  renderGoalDetail();
}
function completeCountdown() {
  const t = timer;
  clearTimer();
  const g = tasks[t.goalId];
  if (!g) return;
  creditSession(g, t.dur);
  if ("Notification" in window && Notification.permission === "granted") {
    navigator.serviceWorker.getRegistration().then((reg) => {
      if (reg) reg.showNotification("🎉 Focus session complete!", {
        body: `${t.dur} minutes on "${g.title}" — stars earned!`,
        icon: "icon-192.png", vibrate: [200, 100, 200],
      });
    }).catch(() => {});
  }
  if (currentGoalId) renderGoalDetail();
}
function timerTick() {
  if (!timer) return;
  if (timer.mode === "count" && Date.now() - timer.startTs >= timer.dur * 60000) { completeCountdown(); return; }
  const disp = $("tmDisplay");
  if (disp && currentGoalId === timer.goalId) disp.textContent = timerDisplayText(timer.goalId);
}
function restoreTimer() {
  try { timer = JSON.parse(localStorage.getItem(TIMER_KEY)); } catch { timer = null; }
  if (timer && timer.mode === "count" && Date.now() - timer.startTs >= timer.dur * 60000) completeCountdown();
}

/* ----- celebration & confetti ----- */
let cbJournalCtx = null;
function celebrate(emoji, title, msg, opts = {}) {
  $("cbEmoji").textContent = emoji;
  $("cbTitle").textContent = title;
  $("cbMsg").textContent = msg;
  $("cbReward").classList.toggle("hidden", !opts.reward);
  if (opts.reward) $("cbReward").textContent = opts.reward;
  cbJournalCtx = opts.journalGoal ? { goal: opts.journalGoal, milestone: opts.milestone || null } : null;
  $("cbJournalBtn").classList.toggle("hidden", !cbJournalCtx);
  $("celebrateOverlay").classList.remove("hidden");
}
$("cbCloseBtn").onclick = () => $("celebrateOverlay").classList.add("hidden");
$("cbJournalBtn").onclick = () => {
  $("celebrateOverlay").classList.add("hidden");
  if (cbJournalCtx) openJournalModal(cbJournalCtx.goal, { milestone: cbJournalCtx.milestone });
};
$("celebrateOverlay").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.classList.add("hidden"); });

function confetti() {
  const box = $("confettiBox");
  const colors = ["#f43f5e", "#f59e0b", "#10b981", "#3b82f6", "#a855f7", "#ec4899", "#fbbf24"];
  for (let i = 0; i < 60; i++) {
    const bit = document.createElement("div");
    bit.className = "confetti-bit";
    bit.style.left = Math.random() * 100 + "vw";
    bit.style.background = colors[i % colors.length];
    bit.style.animationDelay = Math.random() * 0.6 + "s";
    bit.style.transform = `rotate(${Math.random() * 360}deg)`;
    box.appendChild(bit);
    setTimeout(() => bit.remove(), 3000);
  }
}

/* ----- goal create / edit modal ----- */
let goalEditing = null;

function editorRow(container, item) {
  return `<div class="item-row" data-iid="${item ? item.id : uid()}">
    <input type="text" value="${item ? escA(item.text) : ""}" maxlength="100" placeholder="${container === "ms" ? "Milestone…" : "Daily item…"}" autocomplete="off">
    <button type="button" class="row-del" title="Remove">✕</button></div>`;
}
function collectRows(containerId) {
  return [...$(containerId).querySelectorAll(".item-row")]
    .map((r) => ({ id: r.dataset.iid, text: r.querySelector("input").value.trim() }))
    .filter((i) => i.text);
}
/* habit rows: text + per-weekday chips (all on = every day) */
function dyRow(item) {
  const names = ["S", "M", "T", "W", "T", "F", "S"];
  const days = item && item.days && item.days.length ? item.days : null;
  return `<div class="item-row dy-row" data-iid="${item ? item.id : uid()}">
    <div class="dy-main">
      <input type="text" value="${item ? escA(item.text) : ""}" maxlength="100" placeholder="Habit…" autocomplete="off">
      <button type="button" class="row-del" title="Remove">✕</button>
    </div>
    <div class="mini-days">${names.map((n, d) =>
      `<button type="button" data-md="${d}" class="${!days || days.includes(d) ? "on" : ""}">${n}</button>`).join("")}</div>
  </div>`;
}
function collectDyRows() {
  return [...$("gDaily").querySelectorAll(".dy-row")]
    .map((r) => {
      const days = [...r.querySelectorAll("[data-md].on")].map((b) => +b.dataset.md);
      return {
        id: r.dataset.iid,
        text: r.querySelector("input").value.trim(),
        days: days.length === 7 || days.length === 0 ? [] : days,   // [] = every day
      };
    })
    .filter((i) => i.text);
}

function openGoalModal(g) {
  goalEditing = g || null;
  $("goalModalTitle").textContent = g ? "Edit goal" : "New goal";
  $("gDeleteBtn").classList.toggle("hidden", !g);
  $("gName").value = g ? g.title : "";
  $("gWhy").value = g ? (g.why || "") : "";
  $("gDue").value = g ? g.due : "";
  $("gEmojiChips").querySelectorAll("button").forEach((b) =>
    b.classList.toggle("on", b.dataset.e === ((g && g.emoji) || GOAL_EMOJIS[0])));
  $("gColorChips").querySelectorAll("button").forEach((b) =>
    b.classList.toggle("on", b.dataset.c === ((g && g.color) || COLORS[0])));
  $("gMilestones").innerHTML = (g && g.milestones && g.milestones.length ? g.milestones : [null, null]).map((m) => editorRow("ms", m)).join("");
  $("gDaily").innerHTML = (g && g.daily && g.daily.length ? g.daily : [null]).map(dyRow).join("");
  $("goalOverlay").classList.remove("hidden");
  if (!g) setTimeout(() => $("gName").focus(), 60);
}
function closeGoalModal() { $("goalOverlay").classList.add("hidden"); goalEditing = null; }
$("gCancelBtn").onclick = closeGoalModal;
$("goalOverlay").addEventListener("click", (e) => { if (e.target === e.currentTarget) closeGoalModal(); });
$("gAddMilestone").onclick = () => $("gMilestones").insertAdjacentHTML("beforeend", editorRow("ms", null));
$("gAddDaily").onclick = () => $("gDaily").insertAdjacentHTML("beforeend", dyRow(null));
for (const id of ["gMilestones", "gDaily"]) {
  $(id).addEventListener("click", (e) => {
    const del = e.target.closest(".row-del");
    if (del) { del.closest(".item-row").remove(); return; }
    const md = e.target.closest("[data-md]");
    if (md) md.classList.toggle("on");
  });
}
$("gEmojiChips").addEventListener("click", (e) => {
  const b = e.target.closest("[data-e]");
  if (!b) return;
  $("gEmojiChips").querySelectorAll("button").forEach((x) => x.classList.remove("on"));
  b.classList.add("on");
});

$("goalForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const g = goalEditing || {
    id: uid(), kind: "goal", created: todayStr(),
    sessions: [], stars: 0, dailyTicks: {}, milestones: [], daily: [],
  };
  const oldMs = {};
  for (const m of g.milestones || []) oldMs[m.id] = m;
  g.title = $("gName").value.trim();
  g.why = $("gWhy").value.trim();
  g.due = $("gDue").value;
  const em = $("gEmojiChips").querySelector("button.on");
  g.emoji = em ? em.dataset.e : GOAL_EMOJIS[0];
  const co = $("gColorChips").querySelector("button.on");
  g.color = co ? co.dataset.c : COLORS[0];
  g.milestones = collectRows("gMilestones").map((r) =>
    oldMs[r.id] ? Object.assign(oldMs[r.id], { text: r.text }) : { id: r.id, text: r.text, done: false, doneDate: null });
  g.daily = collectDyRows();
  if (!g.title || !g.due) return;
  upsertTask(g);
  closeGoalModal();
  toast(goalEditing ? "Goal updated" : "🎯 Goal set — go get it!");
});
$("gDeleteBtn").onclick = () => {
  if (!goalEditing) return;
  if (confirm(`Delete goal "${goalEditing.title}" and its journal? This can't be undone.`)) {
    for (const j of journalFor(goalEditing.id)) removeTask(j.id);
    removeTask(goalEditing.id);
    closeGoalModal();
    closeGoal();
    toast("Goal deleted");
  }
};

function buildGoalChips() {
  $("gEmojiChips").innerHTML = GOAL_EMOJIS.map((e) => `<button type="button" data-e="${e}">${e}</button>`).join("");
  $("gColorChips").innerHTML = COLORS.map((c) => `<button type="button" data-c="${c}" style="background:${c}"></button>`).join("");
  $("gColorChips").addEventListener("click", (e) => {
    const b = e.target.closest("[data-c]");
    if (!b) return;
    $("gColorChips").querySelectorAll("button").forEach((x) => x.classList.remove("on"));
    b.classList.add("on");
  });
}

/* ----- journal ----- */
let journalCtx = null;   // { goalId, milestone }
let journalPhoto = null;

function openJournalModal(g, opts) {
  journalCtx = { goalId: g.id, milestone: opts.milestone || null };
  journalPhoto = null;
  $("journalTitle").textContent = opts.milestone ? "📔 Milestone memory" : "📔 Today's entry";
  $("journalSub").textContent = opts.milestone
    ? `For milestone: ${opts.milestone}`
    : new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
  $("jText").value = "";
  $("jPhoto").value = "";
  $("jPreview").classList.add("hidden");
  $("journalOverlay").classList.remove("hidden");
}
$("jCancelBtn").onclick = () => $("journalOverlay").classList.add("hidden");
$("journalOverlay").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.classList.add("hidden"); });

$("jPhoto").addEventListener("change", () => {
  const file = $("jPhoto").files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      const MAX = 720;
      const scale = Math.min(1, MAX / Math.max(img.width, img.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      journalPhoto = canvas.toDataURL("image/jpeg", 0.7);
      $("jPreview").src = journalPhoto;
      $("jPreview").classList.remove("hidden");
    };
    img.src = reader.result;
  };
  reader.readAsDataURL(file);
});

$("jSaveBtn").onclick = () => {
  const text = $("jText").value.trim();
  if (!text && !journalPhoto) { toast("Write a line or add a photo first"); return; }
  upsertTask({
    id: uid(), kind: "journal", goalId: journalCtx.goalId,
    date: todayStr(), text, photo: journalPhoto, milestone: journalCtx.milestone,
  });
  $("journalOverlay").classList.add("hidden");
  toast("Saved to your booklet 📖");
};

/* ----- booklet ----- */
let bkPages = [], bkIndex = 0;

function openBooklet(goalId) {
  const g = tasks[goalId];
  if (!g) return;
  const entries = journalFor(goalId);
  const msDone = (g.milestones || []).filter((m) => m.done && m.doneDate && !entries.some((j) => j.milestone === m.text))
    .map((m) => ({ type: "ms", date: m.doneDate, text: m.text }));
  const pages = [{ type: "cover", g }];
  const middle = entries.map((j) => ({ type: "entry", date: j.date, j }))
    .concat(msDone)
    .sort((a, b) => a.date.localeCompare(b.date));
  pages.push(...middle);
  if (g.completed) pages.push({ type: "end", g });
  if (middle.length === 0) pages.push({ type: "empty" });
  bkPages = pages;
  bkIndex = 0;
  renderBkPage();
  $("bookletOverlay").classList.remove("hidden");
}
function renderBkPage() {
  const p = bkPages[bkIndex];
  const fmt = (ds) => strToDate(ds).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
  let html = "";
  if (p.type === "cover") {
    const g = p.g;
    html = `<div class="bk-cover">
      <div class="bk-big">${g.emoji || "🎯"}</div>
      <h2>${esc(g.title)}</h2>
      ${g.why ? `<p style="font-style:italic">"${esc(g.why)}"</p>` : ""}
      <div class="bk-dates">${fmt(g.created || g.due)} — ${g.completed ? fmt(g.completedDate) : "…"}</div>
      <div class="bk-stats">
        ⏱ ${(g.sessions || []).length} focus sessions · ${Math.round(totalFocusMin(g) / 60 * 10) / 10} hours<br>
        ⭐ ${g.stars || 0} stars · 🚩 ${goalProgress(g).done}/${goalProgress(g).total} milestones<br>
        📔 ${journalFor(g.id).length} memories
      </div></div>`;
  } else if (p.type === "entry") {
    html = `<div class="bk-entry-date">${fmt(p.date)}</div>
      ${p.j.milestone ? `<div class="j-ms-tag" style="margin-top:6px">🚩 ${esc(p.j.milestone)}</div>` : ""}
      ${p.j.photo ? `<img class="bk-photo" src="${p.j.photo}" alt="">` : ""}
      <div class="bk-entry-text">${esc(p.j.text || "")}</div>`;
  } else if (p.type === "ms") {
    html = `<div class="bk-ms-page"><div class="bk-big">🚩</div>
      <div class="bk-entry-date">${fmt(p.date)}</div>
      <h2>${esc(p.text)}</h2><p style="color:#8a7f77">Milestone reached!</p></div>`;
  } else if (p.type === "end") {
    html = `<div class="bk-cover"><div class="bk-big">🏆</div>
      <h2>Goal achieved!</h2>
      <p>Every page in this booklet is proof:<br>you showed up, again and again.</p>
      <div class="bk-dates">${fmt(p.g.completedDate)}</div>
      <div class="bk-stats">The end. 💛</div></div>`;
  } else {
    html = `<div class="bk-cover"><div class="bk-big">📖</div>
      <h2>Empty for now…</h2><p>Journal entries and milestones will fill these pages as you work.</p></div>`;
  }
  $("bkPage").innerHTML = html;
  $("bkCount").textContent = `${bkIndex + 1} / ${bkPages.length}`;
  $("bkPrev").disabled = bkIndex === 0;
  $("bkNext").disabled = bkIndex === bkPages.length - 1;
}
$("bkPrev").onclick = () => { if (bkIndex > 0) { bkIndex--; renderBkPage(); } };
$("bkNext").onclick = () => { if (bkIndex < bkPages.length - 1) { bkIndex++; renderBkPage(); } };
$("bkClose").onclick = () => $("bookletOverlay").classList.add("hidden");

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
buildGoalChips();
restoreTimer();
setInterval(timerTick, 1000);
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
