import {
  addDays, clock, dailyTotals, daysBetween, goalOn, partsOf, planDays, dayBlocks, dayWindow, focusText, fullDate, hhmm, isoDate, localDay,
  occurrences, parseDay, ranked, streaks, today, weekStart,
} from "./analysis.js";
import { ALERT_TONES, alertPreferences, BEEP_SPEEDS, COLORS, normalize, Timer, uid } from "./model.js";
import { playAlert, unlockAudio } from "./sound.js";
import { dedupeFirstSync, DEVICE_SETTINGS, merge, restoreMine, stampAll, stampChanges, startTracking } from "./sync.js";
import { dueLabel, longDate, notionTasks, sortTasks, taskGroups, TYPE_COLORS, TYPE_ORDER } from "./tasks.js";

// Bump this label and the asset version in index.html for each release.
const APP_VERSION = "1";
const KEY = "adaptive-pomodoro";
const FONTS = {
  Book: '"Times New Roman", Times, serif',
  Clean: '"Segoe UI", system-ui, sans-serif',
  Friendly: '"Trebuchet MS", "Segoe UI", sans-serif',
  Wide: 'Verdana, "Segoe UI", sans-serif',
  Classic: 'Georgia, "Times New Roman", serif',
  Coder: 'Consolas, "Cascadia Mono", monospace',
};
const DIGITS = {
  Monospace: 'Consolas, "Cascadia Mono", monospace', "Same as text": "inherit", Book: '"Times New Roman", Times, serif',
  Classic: "Georgia, serif", Typewriter: '"Courier New", Courier, monospace', Rounded: '"Arial Rounded MT Bold", "Varela Round", "Segoe UI", sans-serif',
  Narrow: '"Bahnschrift Condensed", "Arial Narrow", sans-serif', Light: '"Segoe UI Light", "Helvetica Neue", sans-serif',
  Bold: '"Arial Black", "Segoe UI", sans-serif',
};
const SIZES = { Small: 14, Medium: 16, Large: 18, "Extra large": 20 };
const CORNERS = { Sharp: 2, Soft: 8, Round: 16 };
const look = (bg, panel, line, ink, muted, focus, brk, font = "Clean", size = "Medium", corners = "Soft", digits = "Monospace") =>
  ({ bg, panel, line, ink, muted, focus, break: brk, font, size, corners, digits });
const THEMES = {
  Paper: look("#ece7dd", "#f5f1e9", "#d6cebf", "#34302a", "#6f675b", "#4f6f58", "#5f6f9a", "Book", "Medium", "Soft", "Same as text"),
  Sage: look("#e5e9e1", "#eff2eb", "#cdd5c7", "#2f352e", "#667063", "#5b7651", "#857399", "Book", "Medium", "Soft", "Same as text"),
  Oat: look("#ebe5d8", "#f4f0e6", "#d8cfbe", "#3a342b", "#716857", "#7c6a48", "#6f8a7c", "Book", "Medium", "Soft", "Same as text"),
  Sand: look("#e9e0d0", "#f3ede2", "#d6cab6", "#3c3328", "#73685a", "#9c6c48", "#6f8590", "Classic", "Medium", "Soft", "Same as text"),
  Clay: look("#e8ddd4", "#f2ebe5", "#d6c6ba", "#3d312b", "#75665d", "#a4634b", "#6c8593", "Book", "Medium", "Soft", "Same as text"),
  Rose: look("#ece3df", "#f6f0ed", "#dacdc7", "#3b3131", "#746665", "#9c6468", "#6f8098", "Classic", "Medium", "Soft", "Same as text"),
  Olive: look("#e6e5d7", "#f0f0e6", "#d2d1bf", "#33352a", "#6a6b5a", "#6b7744", "#94785c", "Book", "Medium", "Soft", "Same as text"),
  Moss: look("#e1e6db", "#ecf0e7", "#cad3c2", "#2e352f", "#637062", "#4d6b4e", "#9b7c5c", "Classic", "Medium", "Soft", "Same as text"),
  Honey: look("#eee6d3", "#f7f1e4", "#ddd0b3", "#3a3225", "#75694f", "#a77a33", "#6c8780", "Book", "Medium", "Soft", "Same as text"),
  Fog: look("#d8dcd8", "#f4f6f4", "#bfc6bf", "#33393a", "#666e6e", "#556f6e", "#97796a", "Classic", "Medium", "Soft", "Same as text"),
  Heather: look("#e7e2e5", "#f1eef0", "#d5ccd2", "#363139", "#6e6670", "#7a6386", "#7f9478", "Book", "Medium", "Soft", "Same as text"),
  Linen: look("#e8e3da", "#f1ede6", "#d3cbbd", "#3a352f", "#736b60", "#8a5c43", "#5d7686", "Classic", "Medium", "Soft", "Same as text"),
};
const LOOK_KEYS = ["bg", "panel", "line", "ink", "muted", "focus", "break", "pause"];
const PAGES = ["Timer", "Tasks", "Calendar", "Settings"];
const PRIMARY = ["START FOCUS", "PAUSE", "RESUME", "START BREAK"];

// Every save notes which items changed (for the Google Sheet merge) and asks for a sync a few seconds later.
let tracking = null;
let saves = 0;
// Sync settings stay on this device: the Sheet's web address, the key and when it last synced.
const SYNC_STORE = "adaptive-pomodoro-sync";
const syncState = { busy: false, again: false, pushing: false, error: "", replaced: [],
  dirty: Boolean(JSON.parse(localStorage.getItem("adaptive-pomodoro-sync") || "null")?.dirty) };
const syncWaiting = { timer: null, poll: null, read: null };
const syncConfig = () => JSON.parse(localStorage.getItem(SYNC_STORE) || "null");
const SHEET_ADDRESS = /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/;
(function connectFromLink() {
  // Scanning the QR code on a connected device opens the app with the address and key after "#".
  // That part of a link never leaves the phone; it is saved and removed from the address bar at once.
  const match = /^#connect=(.+)$/.exec(location.hash);
  if (!match) return;
  history.replaceState(null, "", location.pathname + location.search);
  try {
    const { url, key } = JSON.parse(atob(decodeURIComponent(match[1])));
    if (!SHEET_ADDRESS.test(url) || String(key).length < 16) throw new Error("bad link");
    localStorage.setItem(SYNC_STORE, JSON.stringify({ url, key, lastSync: 0 }));
    setTimeout(() => setNotice("This device is now connected to the Google Sheet."), 500);
  } catch {
    setTimeout(() => setNotice("That connect code could not be read. Scan it again from a connected device."), 500);
  }
})();
function completeParents(data) {
  // When the last subtask of a task is ticked, the task ticks itself; unticking a subtask unticks a task ticked this way.
  // Only the change matters, so a task you untick yourself stays unticked.
  for (const t of data.tasks ?? []) {
    const subs = t.subtasks ?? [];
    const all = subs.length > 0 && subs.every((x) => x.done);
    if (all && !t.all_subs_done && !t.done) {
      Object.assign(t, { done: true, done_at: Date.now() / 1000, auto_done: true });
      setTimeout(() => setNotice(`${t.name} is done: all its subtasks are done.`), 0);
    } else if (!all && t.auto_done && t.done) {
      Object.assign(t, { done: false, done_at: null, auto_done: false });
    }
    if (subs.length) t.all_subs_done = all;
  }
}

const store = {
  load: () => JSON.parse(localStorage.getItem(KEY) || "{}"),
  save: (data) => {
    completeParents(data);
    if (tracking) tracking = stampChanges(data, tracking, Date.now() / 1000);
    saves++;
    syncState.dirty = true;
    localStorage.setItem(KEY, JSON.stringify(data));
    scheduleSync();
  },
};
const savedPage = sessionStorage.getItem("page");
const savedSettingsTool = ["History", "Insights", "Data"].find((page) => page === savedPage);
const ui = {
  page: savedSettingsTool ? "Settings" : PAGES.includes(savedPage) ? savedPage : "Timer",
  span: "Month", day: today(), section: savedSettingsTool ?? "Timer",
};
const main = document.getElementById("main");
const dialog = document.getElementById("dialog");
const timer = new Timer(store, { notify, sound });
tracking = startTracking(timer.data);

const esc = (text) => String(text ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const pad = (n) => String(n).padStart(2, "0");
const data = () => timer.data;
const settings = () => timer.settings;

function setNotice(text) {
  const box = document.getElementById("notice");
  box.textContent = text;
  box.classList.toggle("show", Boolean(text));
  clearTimeout(setNotice.hide);
  setNotice.hide = setTimeout(() => box.classList.remove("show"), 3500);
}

// The app's own "Are you sure?" window, instead of the browser's.
const confirmBox = document.createElement("dialog");
confirmBox.className = "confirm";
document.body.append(confirmBox);
function askConfirm(message, ok = "Delete") {
  return new Promise((resolve) => {
    confirmBox.innerHTML = `<form method="dialog"><p>${esc(message)}</p>
      <div class="row"><button class="btn" value="no">Cancel</button><span class="spacer"></span>
      <button class="btn primary" value="yes">${esc(ok)}</button></div></form>`;
    confirmBox.querySelector("form").addEventListener("submit", (e) => resolve(e.submitter?.value === "yes"), { once: true });
    confirmBox.addEventListener("cancel", () => resolve(false), { once: true });
    confirmBox.showModal();
  });
}

function measureWidth(texts, extra) {
  // Width of the longest label, so a column fits it without wasting room.
  const ctx = (measureWidth.ctx ??= document.createElement("canvas").getContext("2d"));
  // Measured at the size labels are shown in: 0.875 of the chosen text size, never under 14 px.
  const size = Math.max(14, parseFloat(getComputedStyle(document.documentElement).fontSize) * 0.875);
  ctx.font = `${size}px ${getComputedStyle(document.documentElement).getPropertyValue("--font") || "serif"}`;
  return Math.ceil(Math.max(0, ...texts.map((t) => ctx.measureText(t).width))) + extra;
}

function notify(message, config) {
  setNotice(message);
  if (config.notifications && "Notification" in window && Notification.permission === "granted" && document.hidden) {
    new Notification(appName(), { body: message, silent: true });
  }
  sound("end", config);
}

function sound(event, config) {
  // Only the end of a break makes a sound.
  if (event === "end" && !config.silent && config.volume) {
    playAlert(alertPreferences(config)[`${event}_sound`], config.volume, config.beeps ?? 3, config.beep_speed ?? "Quick");
  }
}

function categoryRow(id) {
  return data().categories.find((c) => c.id === id) ?? { id: "", name: "Uncategorized", color: currentLook().muted };
}

function subjectName(id) {
  return data().subjects.find((subject) => subject.id === id)?.name ?? "";
}

function liveSessions() {
  // Saved sessions plus the one running now, so the streak and calendar update while you work.
  const s = timer.state;
  if (s.kind !== "focus" || !["running", "paused", "break"].includes(s.phase)) return data().sessions;
  const now = Date.now() / 1000;
  const breaks = [...(s.breaks ?? []), ...(s.phase === "break" ? [[s.brk.start, now]] : [])];
  return [...data().sessions, { id: s.id, start: s.start, end: now, actual: timer.elapsed(), planned: 0,
    break_seconds: breaks.reduce((sum, [a, b]) => sum + b - a, 0), pauses: s.pauses.map(([a, b]) => [a, b ?? now]),
    breaks, status: "running", task: "", subject: "", category: "", ...s.details, live: true,
    ...(s.parts ? { parts: s.parts } : {}) }];
}

function rowColor(row) {
  // Calendar and History use the subject's color.
  return data().subjects.find((item) => item.id === row.subject)?.color
    ?? (row.category ? categoryRow(row.category).color : currentLook().muted);
}

function darker(hex, amount = 0.28) {
  return "#" + [1, 3, 5].map((n) => pad(Math.round(parseInt(hex.slice(n, n + 2), 16) * (1 - amount)).toString(16))).join("");
}

function itemLabel(kind, id) {
  const items = data()[kind];
  const item = items.find((i) => i.id === id);
  if (!item) return "";
  const parent = items.find((i) => i.id === item.parent);
  return parent ? `${parent.name} - ${item.name}` : item.name;
}

function sessionTitle(row) {
  // Subject - Category - Task, for example "Math - Homework - Lesson 11".
  const category = row.category ? itemLabel("categories", row.category) || categoryRow(row.category).name : "";
  const more = !row.live && row.parts?.length > 1 ? ` + ${row.parts.length - 1} more` : "";
  return ([itemLabel("subjects", row.subject), category, row.task].filter(Boolean).join(" - ") || "Untitled work") + more;
}

function currentLook() {
  // The chosen template, with any colors or styles the user changed on top.
  return { pause: "#d4a95c", ...(THEMES[settings().theme] ?? THEMES.Paper), ...(settings().look ?? {}) };
}

function inkOn(hex) {
  // Dark text on light colors, white text on dark ones.
  const [r, g, b] = [1, 3, 5].map((n) => parseInt(hex.slice(n, n + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.45 ? "#171822" : "#ffffff";
}

function applyTheme() {
  const current = currentLook();
  const root = document.documentElement.style;
  LOOK_KEYS.forEach((key) => root.setProperty(`--${key}`, current[key]));
  root.setProperty("--font", FONTS[current.font] ?? FONTS.Clean);
  root.setProperty("--size", `${SIZES[current.size] ?? 16}px`);
  root.setProperty("--radius", `${CORNERS[current.corners] ?? 8}px`);
  root.setProperty("--digits-font", DIGITS[current.digits] ?? DIGITS.Monospace);
  root.setProperty("--on-focus", inkOn(current.focus));
  document.querySelector('meta[name="theme-color"]').content = current.bg;
  applyBrand();
}

const DEFAULT_NAME = "Adaptive Pomodoro";
const DEFAULT_ICON = { mark: "icons/pomodoro-192.png", tab: "icons/pomodoro.ico" };
const appName = () => settings().app_name || DEFAULT_NAME;

function applyBrand() {
  // The name and icon chosen in Settings, Appearance: browser tab, header and notifications.
  const icon = settings().app_icon;
  document.title = appName();
  const mark = document.querySelector(".app-mark");
  mark.src = icon || DEFAULT_ICON.mark;
  mark.alt = appName();
  const tab = document.querySelector('link[rel="icon"]');
  tab.href = icon || DEFAULT_ICON.tab;
  tab.setAttribute("sizes", icon ? "192x192" : "16x16 32x32 48x48");
}

function shade(color, amount = 0.65) {
  const bg = currentLook().bg;
  const part = (hex, n) => parseInt(hex.slice(n, n + 2), 16);
  return "#" + [1, 3, 5].map((n) => pad(Math.round(part(color, n) + (part(bg, n) - part(color, n)) * amount).toString(16))).join("");
}

// ---------- navigation ----------

const nav = document.getElementById("nav");
const menuToggle = document.getElementById("menu-toggle");

function setMenuOpen(open) {
  menuToggle.setAttribute("aria-expanded", String(open));
  menuToggle.setAttribute("aria-label", open ? "Close screens" : "Open screens");
}

menuToggle.addEventListener("click", () => setMenuOpen(menuToggle.getAttribute("aria-expanded") !== "true"));

function navigate(page) {
  const menuWasOpen = menuToggle.getAttribute("aria-expanded") === "true";
  setMenuOpen(false);
  ui.page = page;
  if (page === "Calendar") ui.span = "Month";
  // Tasks always opens on To do.
  if (page === "Tasks") ui.taskView = "To do";
  sessionStorage.setItem("page", page);
  render();
  if (menuWasOpen) menuToggle.focus();
}

function render() {
  applyTheme();
  document.getElementById("current-screen").textContent = ui.page;
  nav.innerHTML = PAGES.map((p) =>
    `<button class="screen-link" data-page="${p}"${p === ui.page ? ' aria-current="page"' : ""}>${p}</button>`).join("");
  main.innerHTML = "";
  ({ Timer: timerView, Tasks: tasksView, Calendar: calendarView, Settings: settingsView })[ui.page]();
}

nav.addEventListener("click", (e) => {
  const page = e.target.closest("[data-page]")?.dataset.page;
  if (page) navigate(page);
});
document.addEventListener("click", (e) => {
  if (!e.target.closest(".topbar")) setMenuOpen(false);
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && menuToggle.getAttribute("aria-expanded") === "true") {
    setMenuOpen(false);
    menuToggle.focus();
  }
});

// ---------- timer ----------

function command(action, details) {
  unlockAudio();
  if (action === "CONTINUE LAST") return askToContinue();
  if (action === "SWITCH TASK") return openSwitch();
  if (action === "START FOCUS" && "Notification" in window && Notification.permission === "default") {
    Notification.requestPermission();
  }
  if (!timer.command(action, details)) setNotice("That action is unavailable right now.");
  keepAwake();
  if (ui.page === "Timer") timerView();
  if (action === "END FOCUS") {
    const last = data().sessions.at(-1);
    const ref = taskRef(last?.parts?.at(-1)?.task_id ?? last?.task_id);
    const linked = ref && !ref.item.done ? ref : null;
    // Any short or long break time left, even when a long break emptied the short one, asks whether to keep it.
    const next = () => { if (timer.earnedSeconds("short") >= 60 || timer.earnedSeconds("long") >= 60) askAboutBreakTime(); };
    if (linked) askTaskDone(linked, next);
    else next();
  }
}

function askToContinue() {
  const row = timer.lastSession();
  if (!row) return setNotice("There is no recent work block to continue.");
  const gap = Math.max(0, Date.now() / 1000 - row.end);
  const running = ["running", "paused"].includes(timer.state.phase);
  dialog.innerHTML = `<form method="dialog">
    <div class="row"><h2>Continue ${esc(sessionTitle(row))}</h2><span class="spacer"></span>
      <button class="btn icon" value="cancel" title="Close" aria-label="Close">✕</button></div>
    <p>It ended ${focusText(gap)} ago, at ${hhmm(row.end)}.</p>
    ${running ? `<p>The work block you started at ${hhmm(timer.state.start)} becomes part of it.</p>` : ""}
    <div class="delete-choices">
      <button class="btn" value="work">Count those ${focusText(gap)} as work</button>
      <button class="btn" value="now">Continue from now</button>
    </div></form>`;
  dialog.querySelector("form").addEventListener("submit", (event) => {
    const choice = event.submitter?.value;
    if (!["work", "now"].includes(choice)) return;
    timer.continueLast(choice === "work");
    keepAwake();
    setNotice("Work continues.");
    if (ui.page === "Timer") timerView();
    else navigate("Timer");
  });
  if (!dialog.open) dialog.showModal();
}

function taskRef(id) {
  // A linked task id is a task's id, or "task id:subtask id" for a subtask.
  if (!id) return null;
  const [taskId, subId] = String(id).split(":");
  const task = data().tasks.find((t) => t.id === taskId);
  if (!task) return null;
  if (!subId) return { item: task, view: task };
  const sub = task.subtasks?.find((x) => x.id === subId);
  return sub ? { item: sub, view: { ...subView(task, sub), id } } : null;
}

function askTaskDone(ref, then) {
  const task = ref.item;
  dialog.innerHTML = `<form method="dialog"><h2>Is it done?</h2><p>${taskLine(ref.view)}</p>
    <div class="row"><button class="btn" value="no">Not yet</button><span class="spacer"></span>
      <button class="btn primary" value="yes">Mark as done</button></div></form>`;
  dialog.querySelector("form").addEventListener("submit", (event) => {
    if (event.submitter?.value === "yes") {
      Object.assign(task, { done: true, done_at: Date.now() / 1000 });
      timer.save();
      setNotice(`${task.name} marked as done.`);
    }
    setTimeout(then, 0);
  });
  if (!dialog.open) dialog.showModal();
}

function askAboutBreakTime() {
  const left = [["short", "short break"], ["long", "long break"]].filter(([kind]) => timer.earnedSeconds(kind) >= 60)
    .map(([kind, name]) => `${focusText(timer.earnedSeconds(kind))} of ${name}`);
  dialog.innerHTML = `<form method="dialog">
    <h2>Break time left</h2>
    <p>You still have ${left.join(" or ")}.</p>
    <p>Starting a new work block? Keep it for that, or stop and clear it.</p>
    <div class="row"><button class="btn" value="clear">Stop and clear it</button><span class="spacer"></span>
      <button class="btn primary" value="keep">Keep it for my next work block</button></div></form>`;
  dialog.querySelector("form").addEventListener("submit", (event) => {
    timer.keepBreakTime(event.submitter?.value !== "clear");
    setNotice(event.submitter?.value === "clear" ? "Break time cleared." : "Break time kept for your next work block within the hour.");
    if (ui.page === "Timer") timerView();
  });
  dialog.showModal();
}

function timerView() {
  const state = timer.state;
  const working = state.kind === "focus" && ["running", "paused"].includes(state.phase);
  const recentSwitch = working && state.parts?.length > 1 && Date.now() / 1000 - state.parts.at(-1).at < 15 * 60;
  const { task, subject, category } = timer.focusDraft;
  const upcoming = occurrences(data(), today(), addDays(today(), 7))
    .filter((p) => p.start >= Date.now() / 1000 && !p.done).sort((a, b) => a.start - b.start)[0];
  main.innerHTML = `
    <div class="timer-layout ${ui.wasWorking ? "working" : ""}">
      <section class="timer-card" id="timer-card">
        <div class="state-label" id="state-label"></div>
        <div class="digits" id="digits">00:00</div>
        <div class="progress" id="progress"><div></div></div>
        <div class="earned" id="earned"></div>
        <div class="actions" id="actions"></div>
        <div class="muted" id="session-label"></div>
      </section>
      <aside class="side">
        <div class="row side-head"><h2>Work information</h2><span class="spacer"></span>
          <button type="button" class="btn small" data-side="clear" title="Empty the name, subject and category"
            ${task || subject || category ? "" : 'style="visibility:hidden"'}>Clear</button></div>
        <label for="task">What are you working on?</label>
        <div class="suggest-box"><input class="field" id="task" value="${esc(task)}" maxlength="80" autocomplete="off">
          <div class="suggest-list" id="suggest" hidden></div></div>
        <label id="subject-label">Subject</label>
        ${picker("subjects", "subject", subject)}
        <label id="category-label">Category</label>
        ${picker("categories", "category", category)}
        ${working ? `<div class="row side-actions"><button type="button" class="btn" data-side="switch">Switch task</button>
          ${recentSwitch ? '<button type="button" class="btn" data-side="undo-switch">Undo switch</button>' : ""}</div>` : ""}
        <div id="streak">${streakHtml()}</div>
        ${upcoming ? `<h2>Next planned block</h2><div>${esc(upcoming.task || "Work block")}</div>
          <div class="muted">${fullDate(localDay(upcoming.start))} ${hhmm(upcoming.start)}</div>` : ""}
        <div class="hint">Ctrl+Space starts, pauses or resumes</div>
      </aside>
    </div>`;
  suggestTasks(main.querySelector("#task"), main.querySelector("#suggest"), () => timer.focusDraft.subject, (t) => {
    timer.setFocusDetails({ task: t.name, subject: t.subject, category: t.category, task_id: t.id });
    timerView();
  }, (typed) => {
    // Free text is fine: it just isn't linked to a task.
    timer.setFocusDetails({ task: typed, task_id: "" });
    showClear();
    paintTimer();
  });
  bindPickers(main, (field, value) => {
    timer.setFocusDetails({ [field]: value });
    showClear();
    paintTimer();
  });
  const busy = working || state.phase === "break";
  const layout = main.querySelector(".timer-layout");
  if (Boolean(ui.wasWorking) !== busy) requestAnimationFrame(() => requestAnimationFrame(() => layout.classList.toggle("working", busy)));
  ui.wasWorking = busy;
  main.querySelector("#actions").addEventListener("click", (e) => {
    const action = e.target.closest("[data-action]")?.dataset.action;
    if (action) command(action);
  });
  main.querySelector(".side").addEventListener("click", (e) => {
    const side = e.target.closest("[data-side]")?.dataset.side;
    if (side === "clear") {
      timer.setFocusDetails({ task: "", subject: "", category: "", task_id: "" });
      timerView();
    }
    if (side === "switch") openSwitch();
    if (side === "undo-switch") {
      timer.undoSwitch();
      setNotice("Switch taken back.");
      timerView();
    }
  });
  ui.signature = null;
  paintTimer();
}

function showClear() {
  // Clear keeps its place in the heading, so the panel never jumps when it appears.
  const { task, subject, category } = timer.focusDraft;
  const button = main.querySelector('[data-side="clear"]');
  if (button) button.style.visibility = task || subject || category ? "" : "hidden";
}

function tag(item, kind) {
  // In a dropdown list a sub-item shows its own name; elsewhere it shows "Group - Name".
  const name = kind ? itemLabel(kind, item.id) : item.name;
  return `<span class="tag" style="--pill:${esc(item.color)}">${esc(name)}</span>`;
}

function picker(kind, field, selected, prefix = "", short = false) {
  // A dropdown whose choices are small labels in each item's own color. A short one shows a subcategory by its own name.
  const items = data()[kind];
  const chosen = items.find((item) => item.id === selected);
  return `<div class="picker" id="${prefix}${field}" data-field="${field}" data-kind="${kind}" data-value="${esc(selected ?? "")}" ${short ? "data-short" : ""}>
    <button type="button" class="field picker-button" aria-haspopup="listbox" aria-expanded="false" aria-labelledby="${prefix}${field}-label">
      <span class="picker-value">${chosen ? tag(chosen, short ? null : kind) : ""}</span><span class="chevron" aria-hidden="true"></span></button>
    <div class="picker-list" role="listbox" aria-labelledby="${prefix}${field}-label" hidden>${items.map((item) =>
      `<button type="button" class="picker-option ${item.parent ? "child" : ""}" role="option" data-pick="${esc(item.id)}" aria-selected="${item.id === selected}">${tag(item)}</button>`).join("")
      || '<span class="muted">Add some in Settings → Subjects & categories</span>'}</div></div>`;
}

function bindPickers(container, onPick = () => {}) {
  for (const box of container.querySelectorAll(".picker")) {
    const button = box.querySelector(".picker-button");
    const list = box.querySelector(".picker-list");
    button.addEventListener("click", () => openPicker(list.hidden ? box : null));
    list.addEventListener("click", (e) => {
      const option = e.target.closest("[data-pick]");
      if (!option) return;
      // Choosing the selected item again leaves the field blank.
      const value = option.getAttribute("aria-selected") === "true" ? "" : option.dataset.pick;
      box.dataset.value = value;
      const item = data()[box.dataset.kind].find((i) => i.id === value);
      button.querySelector(".picker-value").innerHTML = item ? tag(item, "short" in box.dataset ? null : box.dataset.kind) : "";
      list.querySelectorAll("[data-pick]").forEach((o) => o.setAttribute("aria-selected", String(o.dataset.pick === value)));
      openPicker(null);
      button.focus();
      onPick(box.dataset.field, value);
    });
  }
}

function openPicker(box) {
  for (const other of document.querySelectorAll(".picker")) {
    const open = other === box;
    const list = other.querySelector(".picker-list");
    list.hidden = !open;
    other.querySelector(".picker-button").setAttribute("aria-expanded", String(open));
    if (open) {
      // Near the bottom of the screen the list opens upwards, so it never runs off the screen.
      list.classList.remove("up", "cols", "flip-x");
      const below = window.innerHeight - other.getBoundingClientRect().bottom;
      const above = other.getBoundingClientRect().top;
      // In a pop-up the page cannot scroll, so a list that does not fit opens towards the larger space,
      // and a list too long for that space is laid out in two columns.
      const inPopup = Boolean(other.closest("dialog"));
      list.style.gridTemplateRows = "";
      if (inPopup && list.offsetHeight + 16 > Math.max(above, below)) {
        list.classList.add("cols");
        list.style.gridTemplateRows = `repeat(${Math.ceil(list.querySelectorAll(".picker-option").length / 2)}, auto)`;
      }
      if (list.offsetHeight + 16 > below && above > below && (inPopup || list.offsetHeight + 16 <= above)) list.classList.add("up");
      // On the page, a list that fits neither way scrolls the page just enough to show it.
      else if (list.offsetHeight + 16 > below && !inPopup) list.scrollIntoView({ block: "nearest" });
      if (list.getBoundingClientRect().right > window.innerWidth - 8) list.classList.add("flip-x");
    }
  }
}
document.addEventListener("click", (e) => { if (!e.target.closest(".picker")) openPicker(null); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") openPicker(null); });

function suggestTasks(input, list, subjectOf, onPick, onType) {
  // Under a name field: the most urgent open tasks, for the chosen subject, matching what is typed.
  // A name already in the field does not filter the list; typing does.
  let typing = false;
  const show = () => {
    const chosen = subjectOf();
    const typed = typing ? input.value.trim().toLowerCase() : "";
    const fits = (t) => !t.done && (!chosen || t.subject === chosen);
    const named = (t) => !typed || t.name.toLowerCase().includes(typed);
    // Each task is followed by its open subtasks, indented; a task also shows when only a subtask matches.
    const open = [];
    for (const t of sortTasks(data().tasks.filter((x) => !x.done), categoryRank)) {
      if (open.filter((x) => !x.sub).length >= 6) break;
      const subs = sortTasks((t.subtasks ?? []).map((x) => ({ ...subView(t, x), id: `${t.id}:${x.id}`, sub: true }))
        .filter((x) => fits(x) && (named(x) || named(t))), categoryRank);
      if ((fits(t) && named(t)) || subs.length) open.push(t, ...subs);
    }
    list.style.setProperty("--c-subject", `${measureWidth(data().subjects.map((s) => itemLabel("subjects", s.id)), 26)}px`);
    list.style.setProperty("--c-type", `${measureWidth(data().categories.map((c) => c.name), 26)}px`);
    list.innerHTML = open.map((t) => {
      const subject = data().subjects.find((x) => x.id === t.subject);
      const category = data().categories.find((x) => x.id === t.category);
      return `<button type="button" class="suggest-item ${t.sub ? "sub" : ""}" data-task="${esc(t.id)}">
        <span class="sg-subject">${subject && !t.sub ? tag(subject, "subjects") : ""}</span><span class="sg-name">${esc(t.name)}</span>
        <span class="sg-type">${category ? tag(category) : ""}</span></button>`;
    }).join("");
    list.hidden = !open.length;
  };
  input.addEventListener("focus", show);
  input.addEventListener("input", () => { typing = true; onType(input.value); show(); });
  input.addEventListener("blur", () => setTimeout(() => { list.hidden = true; }, 150));
  list.addEventListener("mousedown", (e) => e.preventDefault());
  list.addEventListener("click", (e) => {
    const t = taskRef(e.target.closest("[data-task]")?.dataset.task)?.view;
    if (t) { list.hidden = true; onPick(t); }
  });
}

function openSwitch() {
  // SWITCH TASK: name the next task; the clock and the break time carry on.
  const s = timer.state;
  const previousRef = taskRef(s.details?.task_id);
  const previous = previousRef && !previousRef.item.done ? previousRef.item : null;
  dialog.innerHTML = `<form method="dialog">
    <div class="row"><h2>Switch task</h2><span class="spacer"></span>
      <button class="btn icon" value="cancel" title="Close" aria-label="Close">✕</button></div>
    <div class="grid">
      <label for="sw-task">Now working on</label>
      <div class="suggest-box"><input class="field" id="sw-task" autocomplete="off"><div class="suggest-list" id="sw-suggest" hidden></div></div>
      <label id="sw-subject-label">Subject</label>${picker("subjects", "subject", "", "sw-")}
      <label id="sw-category-label">Category</label>${picker("categories", "category", "", "sw-")}
      ${previous ? `<span></span><label class="row"><input type="checkbox" class="switch" id="sw-done"> Mark ${esc(previous.name)} as done</label>` : ""}
    </div>
    <div class="row"><span class="spacer"></span><button class="btn primary" value="switch">Switch</button></div></form>`;
  const form = dialog.querySelector("form");
  bindPickers(form);
  let taskId = "";
  const set = setPicker;
  const input = form.querySelector("#sw-task");
  suggestTasks(input, form.querySelector("#sw-suggest"), () => form.querySelector("#sw-subject").dataset.value, (t) => {
    input.value = t.name;
    taskId = t.id;
    set(form.querySelector("#sw-subject"), t.subject);
    set(form.querySelector("#sw-category"), t.category);
  }, () => { taskId = ""; });
  form.addEventListener("submit", (event) => {
    if (event.submitter?.value !== "switch") return;
    if (previous && form.querySelector("#sw-done")?.checked) Object.assign(previous, { done: true, done_at: Date.now() / 1000 });
    timer.switchTask({ task: input.value.trim(), subject: form.querySelector("#sw-subject").dataset.value,
      category: form.querySelector("#sw-category").dataset.value, task_id: taskId });
    setNotice("Switched. The clock keeps running.");
    timerView();
  });
  // Nothing is focused, so no list opens until the user clicks into a field.
  dialog.showModal();
  document.activeElement?.blur();
}

function streakHtml() {
  const totals = dailyTotals(liveSessions());
  const day = today();
  const goalFor = (d) => goalOn(settings(), d);
  const goal = goalFor(today());
  const [current, longest] = streaks(totals, data().rests, goalFor, day);
  const done = totals[day] ?? 0;
  const plural = (n) => `${n} day${n === 1 ? "" : "s"}`;
  let status = `${focusText(goal - done)} left today to keep the streak.`;
  if (data().rests.includes(day)) status = "Rest day. The streak is kept.";
  else if (done >= goal) status = "Today counts.";
  return `<h2>Streak</h2>
    <div class="streak-number" style="color:${current ? "var(--focus)" : "var(--ink)"}">${plural(current)}</div>
    <div>Today ${focusText(done)} of ${focusText(goal)}</div>
    <div class="bar"><div style="width:${Math.min(100, 100 * done / goal)}%"></div></div>
    <div class="${done >= goal ? "" : "muted"}">${status}</div>
    <div class="muted" style="margin-top:4px">Longest streak ${plural(longest)}</div>`;
}

function paintTimer() {
  const card = document.getElementById("timer-card");
  if (!card) return;
  const s = timer.state;
  const kind = s.kind ?? "focus";
  const onBreak = s.phase === "break";
  const name = { focus: "Work", short: "Short break", long: "Long break" }[kind];
  const label = { idle: "Ready to work", ready: `${name} ready`, countdown: `${name} starts in`,
    running: name, paused: "Work paused",
    break: onBreak && (s.brk.deadline <= Date.now() / 1000 ? "Break time is up" : s.brk.kind === "short" ? "Short break" : "Long break") }[s.phase];
  const stopwatch = kind === "focus" && !onBreak && (s.config ?? settings()).earned_breaks;
  const seconds = stopwatch && s.phase !== "countdown" ? timer.elapsed() : Math.ceil(timer.remaining());
  const overtime = onBreak && seconds < 0;
  const digits = document.getElementById("digits");
  digits.textContent = overtime ? `-${clock(-seconds)}` : clock(seconds);
  digits.classList.toggle("with-hours", seconds >= 3600);
  const color = s.phase === "paused" ? "var(--pause)" : kind === "focus" && !onBreak ? "var(--focus)" : "var(--break)";
  card.style.setProperty("--state", color);
  const solid = currentLook()[s.phase === "paused" ? "pause" : kind === "focus" && !onBreak ? "focus" : "break"];
  card.style.setProperty("--on-state", inkOn(solid));
  const planned = onBreak ? s.brk.deadline - s.brk.start : (s.planned ?? settings().focus) + (s.extensions ?? 0);
  const progress = document.getElementById("progress");
  progress.style.visibility = stopwatch || ["idle", "ready", "countdown"].includes(s.phase) ? "hidden" : "visible";
  progress.firstElementChild.style.width = `${100 * Math.max(0, planned - seconds) / planned}%`;
  const earned = document.getElementById("earned");
  const signed = (n) => (n < 0 ? `-${clock(-n)}` : clock(n));
  if (onBreak) {
    // The break line keeps counting during a break and goes below zero in overtime.
    const balance = timer.balanceSeconds(s.brk.kind);
    earned.textContent = `${s.brk.kind === "long" ? "Long break" : "Break"} ${signed(balance)}   ·   Work so far ${clock(timer.elapsed())}`;
  } else if (kind === "focus" && ["running", "paused"].includes(s.phase)) {
    const balance = timer.balanceSeconds("short");
    const left = timer.longWorkLeft();
    earned.textContent = `Break ${signed(balance)}   ·   ${left ? `Long break in ${focusText(left)}` : `Long break ${clock(timer.earnedSeconds("long"))}`}`;
  } else earned.textContent = "";
  const actions = timer.actions();
  const details = s.details ?? {};
  const signature = JSON.stringify([label, actions, s.id, details.task, details.subject, details.category, s.parts?.length]);
  if (signature === ui.signature) return;
  ui.signature = signature;
  document.getElementById("state-label").textContent = label;
  const LABELS = { "TAKE SHORT BREAK": "TAKE BREAK", "CONTINUE LAST": "CONTINUE LAST WORK", "END BREAK": "BACK TO WORK",
    "END FOCUS": "END WORK", "START FOCUS": "START WORK" };
  const rank = (a) => (a.startsWith("TAKE") ? 0 : a === "END FOCUS" ? 2 : 1);
  document.getElementById("actions").innerHTML = actions.filter((a) => a !== "SWITCH TASK")
    .sort((a, b) => rank(a) - rank(b)).map((a) =>
      `<button class="btn action ${a === "END FOCUS" ? "end" : ""}" data-action="${a}">${LABELS[a] ?? a.replace("FOCUS", "WORK")}</button>`).join("");
  const named = details.task || details.subject || details.category;
  document.getElementById("session-label").textContent = kind === "focus" && named ? sessionTitle(details) : "";
}

// ---------- screen wake lock ----------

let wakeLock = null;
async function keepAwake() {
  const onBreak = timer.state.phase === "break" || ["short", "long"].includes(timer.state.kind);
  const wanted = settings().keep_awake && onBreak && timer.state.phase !== "idle" && "wakeLock" in navigator;
  try {
    if (wanted && !wakeLock && document.visibilityState === "visible") {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => { wakeLock = null; });
    } else if (!wanted && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch (error) {
    setNotice(`The screen could not be kept on: ${error.message}`);
  }
}
document.addEventListener("visibilitychange", () => {
  pulse();
  keepAwake();
  // Leaving the app sends waiting changes at once; coming back fetches changes from other devices.
  if (document.visibilityState === "hidden" ? syncWaiting.timer : true) syncNow();
});

// ---------- history ----------

function historyView(target) {
  // Grouped by month (the latest open, older ones folded), then by week and day, each with its work time.
  const months = groupedHistory(liveSessions());
  const allDays = new Map(months.flatMap(([, days]) => days));
  target.innerHTML = `<h2>History</h2>${months.length ? "" : '<p class="muted">No work sessions yet.</p>'}
    <div id="list">${months.map(([month, days], i) => `<details class="history-month" ${i === 0 ? "open" : ""}>
      <summary><span>${parseDay(`${month}-01`).toLocaleString("en-GB", { month: "long", year: "numeric" })}</span>
        <b>${focusText(days.reduce((sum, [, rows]) => sum + workOf(rows), 0))}</b></summary>
      ${weekGroups(days, allDays)}</details>`).join("")}</div>`;
  bindSessionList(target.querySelector("#list"));
}

function weekGroups(days, allDays) {
  // Inside a month: one folded row per week (Monday to Sunday) with its work time; click it to see the days.
  // A week that crosses into another month is shown whole under both months, all seven days, until it ends.
  const mondays = [...new Set(days.map(([day]) => weekStart(day)))];
  const weeks = mondays.map((monday) => [monday, Array.from({ length: 7 }, (_, i) => addDays(monday, 6 - i))
    .filter((day) => allDays.has(day)).map((day) => [day, allDays.get(day)])]);
  return weeks.map(([monday, list]) => `<details class="history-week">
    <summary><span>${longDate(monday)} – ${longDate(addDays(monday, 6))}</span>
      <b>${focusText(list.reduce((sum, [, rows]) => sum + workOf(rows), 0))}</b></summary>
    ${dayGroups(list)}</details>`).join("");
}

function workOf(rows) {
  return rows.reduce((sum, r) => sum + (r.actual ?? 0), 0);
}

function groupedHistory(sessions) {
  // [[YYYY-MM, [[day, rows newest first], ...]], ...], newest first.
  const months = new Map();
  for (const row of [...sessions].sort((a, b) => b.start - a.start)) {
    const day = localDay(row.start);
    const days = months.get(day.slice(0, 7)) ?? new Map();
    months.set(day.slice(0, 7), days);
    days.set(day, [...(days.get(day) ?? []), row]);
  }
  return [...months].map(([month, days]) => [month, [...days]]);
}

function dayGroups(days) {
  return days.map(([day, rows]) => `<h3 class="history-day"><span>${parseDay(day).toLocaleString("en-US", { weekday: "long" })}, ${longDate(day)}</span>
    <span>${focusText(workOf(rows))}</span></h3>${rows.map(sessionCard).join("")}`).join("");
}

function foldAway(box) {
  // Closes smoothly, then leaves the page.
  box.classList.add("closing");
  setTimeout(() => box.remove(), matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 280);
}

function showSubjectSessions(card, first, last) {
  // Month, Activities: every work block of one subject this month opens under it; double-click again closes it.
  const open = card.nextElementSibling?.classList.contains("subject-sessions");
  card.parentElement.querySelectorAll(".subject-sessions").forEach(foldAway);
  if (open) return;
  const subjects = new Set(card.dataset.activity.split(","));
  const counts = (row) => (partsOf(row).length ? partsOf(row).some((p) => subjects.has(p.subject ?? "")) : subjects.has(row.subject ?? ""));
  const rows = liveSessions().filter((r) => localDay(r.start) >= first && localDay(r.start) <= last && counts(r));
  card.insertAdjacentHTML("afterend", `<div class="subject-sessions">${dayGroups(groupedHistory(rows).flatMap(([, days]) => days))}</div>`);
  bindSessionList(card.nextElementSibling);
}

function bindSessionList(list) {
  // Double-click anywhere on a card to edit it. No pencil buttons.
  list.addEventListener("click", (e) => { if (e.target.closest("[data-continue]")) askToContinue(); });
  list.addEventListener("dblclick", (e) => {
    if (e.target.closest("button")) return;
    const id = e.target.closest("[data-edit]")?.dataset.edit;
    if (id) openSession(id);
  });
}

function openSession(id) {
  const row = data().sessions.find((r) => r.id === id);
  if (row) editSession(row);
  else if (timer.state.id === id) editLive();
}

function sessionCard(row) {
  const day = localDay(row.start);
  const end = row.live ? "now" : localDay(row.end) === day ? hhmm(row.end) : `${fullDate(localDay(row.end))} ${hhmm(row.end)}`;
  const status = row.live ? "In progress" : row.status[0].toUpperCase() + row.status.slice(1);
  return `<div class="card editable" data-edit="${esc(row.id)}" title="Double-click to edit">
    <div class="grow">
      <div class="title">${esc(sessionTitle(row))}</div>
      <div><span class="swatch" style="background:${esc(rowColor(row))}"></span>${fullDate(day)} · ${status}</div>
      <div class="muted">${hhmm(row.start)} to ${end} · ${focusText(row.actual)} worked · ${focusText(row.break_seconds)} break</div>
      ${partsOf(row).map((p) => `<div class="part-line"><span class="swatch" style="background:${esc(rowColor(p))}"></span>${esc(sessionTitle({ ...p, parts: null }))} · ${focusText(p.work)}</div>`).join("")}
    </div>
    ${!row.live && timer.lastSession()?.id === row.id ? `<button class="btn icon" data-continue title="Continue this work block" aria-label="Continue this work block">▶</button>` : ""}
  </div>`;
}

// ---------- dialogs ----------

function categoryOptions(selected) {
  return `<option value="">Uncategorized</option>` + data().categories.map((c) =>
    `<option value="${esc(c.id)}" ${c.id === selected ? "selected" : ""}>${esc(c.name)}</option>`).join("");
}

function subjectOptions(selected) {
  return '<option value="">No subject</option>' + data().subjects.map(({ id, name }) =>
    `<option value="${esc(id)}" ${id === selected ? "selected" : ""}>${esc(name)}</option>`).join("");
}

const openModal = dialog.showModal.bind(dialog);
dialog.showModal = () => {
  document.documentElement.classList.add("modal-open");
  dialog.classList.toggle("high", Boolean(dialog.querySelector(".picker")));
  openModal();
};
dialog.addEventListener("close", () => document.documentElement.classList.remove("modal-open"));
dialog.addEventListener("click", (e) => {
  if (e.target !== dialog) return;
  const r = dialog.getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close();
});

function formDialog(title, fields, onSave, onDelete, extra) {
  dialog.innerHTML = `<form method="dialog">
    <div class="row"><h2>${esc(title)}</h2><span class="spacer"></span>
      <button class="btn icon" value="cancel" title="Close" aria-label="Close">✕</button></div>
    <div class="errors" id="errors"></div>
    <div class="grid">${fields.map(([key, label, value, options]) => options?.subtasks ? `
      <label>${esc(label)}</label><div class="sub-list" id="f-subtasks">${value.map(subtaskRow).join("")}
        <button type="button" class="btn" data-add-sub>+ Add subtask</button></div>` : options?.parts ? `
      <label>${esc(label)}</label><div class="part-list" id="f-parts">${value.map((p, i) => partRow(p, i)).join("")}
        <button type="button" class="btn" data-add-part>+ Add task</button></div>` : options?.breaks ? `
      <label>${esc(label)}</label><div class="break-list" id="f-breaks">${value.map(breakRow).join("")}
        <button type="button" class="btn" data-add-break>+ Add break</button></div>` : options?.date ? `
      <label for="f-${key}">${esc(label)}</label>${dateField(`f-${key}`, key, value)}` : options?.suggest ? `
      <label for="f-${key}">${esc(label)}</label><div class="suggest-box"><input class="field" id="f-${key}" name="${key}" value="${esc(value)}" autocomplete="off">
        <div class="suggest-list" id="f-${key}-suggest" hidden></div></div>` : options?.picker ? `
      <label id="f-${key}-label">${esc(label)}</label>${picker(options.picker, key, value, "f-")}` : `
      <label for="f-${key}">${esc(label)}</label>
      ${options ? `<select class="field" id="f-${key}" name="${key}">${options}</select>`
        : key === "notes" ? `<textarea class="field" id="f-${key}" name="${key}" rows="3">${esc(value)}</textarea>`
        : `<input class="field" id="f-${key}" name="${key}" value="${esc(value)}">`}`).join("")}
    </div>
    <div class="row">
      ${onDelete ? '<button class="btn icon" value="delete" title="Delete" aria-label="Delete">🗑️</button>' : ""}
      <span class="spacer"></span>
      ${extra ? `<button class="btn" value="extra">${esc(extra.label)}</button>` : ""}
      <button class="btn primary" value="save">Save</button>
    </div></form>`;
  const form = dialog.querySelector("form");
  bindPickers(form);
  form.querySelector("#f-subtasks")?.addEventListener("click", (e) => {
    if (e.target.closest("[data-remove-sub]")) e.target.closest(".sub-row").remove();
    const add = e.target.closest("[data-add-sub]");
    if (add) {
      // A new subtask starts with the task's subject, type and due date as they are in the form now.
      add.insertAdjacentHTML("beforebegin", subtaskRow({ name: "", done: false, subject: form.querySelector("#f-subject")?.dataset.value ?? "",
        category: form.querySelector("#f-category")?.dataset.value ?? "", due: parseDay8(form.querySelector("#f-due")?.value ?? "") || "" }));
      bindPickers(add.previousElementSibling);
      add.previousElementSibling.querySelector(".sub-name").focus();
    }
  });
  form.querySelector("#f-parts")?.addEventListener("click", (e) => {
    if (e.target.closest("[data-remove-part]")) e.target.closest(".part-row").remove();
    const add = e.target.closest("[data-add-part]");
    if (add) {
      add.insertAdjacentHTML("beforebegin", partRow({ at: null, task: "", subject: "", category: "" }, Date.now()));
      bindPickers(add.previousElementSibling);
    }
  });
  form.querySelector("#f-breaks")?.addEventListener("click", (e) => {
    if (e.target.closest("[data-remove-break]")) e.target.closest(".break-row").remove();
    if (e.target.closest("[data-add-break]")) e.target.closest("[data-add-break]").insertAdjacentHTML("beforebegin", breakRow(["", ""]));
  });
  form.addEventListener("submit", (event) => {
    const choice = event.submitter?.value;
    if (choice === "delete") {
      event.preventDefault();
      askConfirm(`Delete this ${title.toLowerCase().replace(/^edit /, "")}? This cannot be undone.`).then((yes) => {
        if (!yes) return;
        onDelete();
        timer.save();
        dialog.close();
        render();
      });
      return;
    }
    if (choice === "extra") {
      event.preventDefault();
      extra.run();
      return;
    }
    if (choice !== "save") return;
    event.preventDefault();
    const values = Object.fromEntries(new FormData(form));
    form.querySelectorAll(".picker").forEach((box) => { if (!box.closest(".part-row, .sub-row")) values[box.dataset.field] = box.dataset.value; });
    values.subtasks = [...form.querySelectorAll(".sub-row")].map((r) => ({ id: r.dataset.subId || uid(),
      name: r.querySelector(".sub-name").value.trim(), done: r.querySelector("input[type=checkbox]").checked,
      subject: r.querySelector('[data-field="subject"]').dataset.value, category: r.querySelector('[data-field="category"]').dataset.value,
      dueText: r.querySelector(".date-field .field").value.trim() })).filter((s) => s.name);
    values.parts = [...form.querySelectorAll(".part-row")].map((r) => ({ at: r.querySelector(".part-at").value.trim(),
      task: r.querySelector(".part-name").value.trim(), subject: r.querySelector('[data-field="subject"]').dataset.value,
      category: r.querySelector('[data-field="category"]').dataset.value, task_id: r.dataset.taskId ?? "" }));
    values.breaks = [...form.querySelectorAll(".break-row")].map((r) => [...r.querySelectorAll("input")].map((i) => i.value.trim()));
    const problems = onSave(values);
    if (problems?.length) {
      dialog.querySelector("#errors").innerHTML = problems.map(esc).join("<br>");
      return;
    }
    timer.save();
    dialog.close();
    render();
  });
  dialog.showModal();
}

function dateTimeText(timestamp) {
  return `${fullDate(localDay(timestamp))} ${hhmm(timestamp)}`;
}

function parseDateTime(text) {
  const match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\s+(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!match) return null;
  const [, d, m, y, hh, mm] = match.map(Number);
  const date = new Date(y, m - 1, d, hh, mm);
  return date.getDate() === d && date.getMonth() === m - 1 && hh < 24 && mm < 60 ? date.getTime() / 1000 : null;
}

function breakRow([from, to]) {
  const text = (t) => (typeof t === "number" ? hhmm(t) : t);
  return `<div class="break-row"><input class="field" value="${esc(text(from))}" aria-label="Break start">
    <span>to</span><input class="field" value="${esc(text(to))}" aria-label="Break end">
    <button type="button" class="btn icon" data-remove-break title="Delete break" aria-label="Delete break">🗑️</button></div>`;
}

function readBreaks(list, start, latest, problems) {
  // Break times are HH:MM on the work block's day; a time before the start belongs to the next day.
  const result = [];
  for (const [from, to] of list) {
    const a = minutesOf(from);
    const b = minutesOf(to);
    if (a === null || b === null) { problems.push("Breaks: enter each start and end as HH:MM."); continue; }
    const day = new Date(start * 1000);
    const at = (m) => {
      const d = new Date(day.getFullYear(), day.getMonth(), day.getDate(), Math.floor(m / 60), m % 60).getTime() / 1000;
      return d < start - 60 ? d + 86400 : d;
    };
    const s = at(a);
    let e = at(b);
    if (e <= s) e += 86400;
    if (s < start - 60 || e > latest + 60) { problems.push(`Breaks: ${from} to ${to} is outside the work block.`); continue; }
    if (e - s >= 60) result.push([s, e]);
  }
  return result.sort((x, y) => x[0] - y[0]);
}

function mergeSpans(spans) {
  const merged = [];
  for (const [a, b] of [...spans].sort((x, y) => x[0] - y[0])) {
    if (merged.length && a <= merged.at(-1)[1]) merged.at(-1)[1] = Math.max(merged.at(-1)[1], b);
    else merged.push([a, b]);
  }
  return merged;
}

function insideSpan(breaks, start, end) {
  return breaks.reduce((sum, [a, b]) => sum + Math.max(0, Math.min(b, end) - Math.max(a, start)), 0);
}

function setPicker(box, value) {
  box.dataset.value = value;
  const item = data()[box.dataset.kind].find((i) => i.id === value);
  box.querySelector(".picker-value").innerHTML = item ? tag(item, "short" in box.dataset ? null : box.dataset.kind) : "";
}

function taskSuggestions(link) {
  // The Task field of a work block suggests tasks and subtasks like "What are you working on?".
  const form = dialog.querySelector("form");
  const input = form.querySelector("#f-task");
  if (!input) return;
  suggestTasks(input, form.querySelector("#f-task-suggest"), () => form.querySelector("#f-subject")?.dataset.value, (t) => {
    input.value = t.name;
    Object.assign(link, { name: t.name, id: t.id });
    setPicker(form.querySelector("#f-subject"), t.subject);
    setPicker(form.querySelector("#f-category"), t.category);
  }, () => {});
}

function editLive() {
  // The block running now: name, subject, category and its breaks.
  const s = timer.state;
  const details = s.details ?? {};
  const link = { name: details.task ?? "", id: details.task_id ?? "" };
  formDialog("Edit current work block", [
    ["task", "Task", details.task ?? "", { suggest: true }],
    ["subject", "Subject", details.subject ?? "", { picker: "subjects" }],
    ["category", "Category", details.category ?? "", { picker: "categories" }],
    ["breaks", "Breaks", s.breaks ?? [], { breaks: true }],
  ], (v) => {
    const problems = [];
    const now = Date.now() / 1000;
    const breaks = readBreaks(v.breaks, s.start, s.phase === "break" ? s.brk.start : now, problems);
    if (problems.length) return problems;
    // Time taken off a break becomes work, and the other way round.
    s.accrued = Math.max(0, s.accrued + insideSpan(s.breaks ?? [], s.start, now) - insideSpan(breaks, s.start, now));
    s.breaks = breaks;
    timer.setFocusDetails({ task: v.task, subject: v.subject, category: v.category, task_id: v.task.trim() === link.name ? link.id : "" });
    return [];
  });
  taskSuggestions(link);
}

function stampOn(start, m) {
  // HH:MM on the work block's day; a time before the start belongs to the next day.
  const day = new Date(start * 1000);
  const d = new Date(day.getFullYear(), day.getMonth(), day.getDate(), Math.floor(m / 60), m % 60).getTime() / 1000;
  return d < start - 60 ? d + 86400 : d;
}

function subtaskRow(s) {
  // Name, subject, type and due date, like a task of its own.
  const key = uid().slice(0, 8);
  return `<div class="sub-row" data-sub-id="${esc(s.id ?? "")}"><input type="checkbox" class="switch" ${s.done ? "checked" : ""} aria-label="Done">
    <input class="field sub-name" value="${esc(s.name ?? "")}" aria-label="Subtask name">
    ${picker("subjects", "subject", s.subject ?? "", `s${key}-`, true)}${picker("categories", "category", s.category ?? "", `s${key}-`, true)}
    ${dateField(`s${key}-due`, "", s.due ?? "", "Subtask due date")}
    <button type="button" class="btn icon" data-remove-sub title="Delete subtask" aria-label="Delete subtask">🗑️</button></div>`;
}

function dateField(id, name, iso, label = "") {
  // A text field in DD/MM/YYYY; clicking it opens the app's small calendar, and picking a day fills it in.
  return `<div class="date-field"><input class="field" id="${id}" ${name ? `name="${name}"` : ""} value="${iso ? fullDate(iso) : ""}" autocomplete="off"
    ${label ? `aria-label="${esc(label)}"` : ""}></div>`;
}

const MONTHS = Array.from({ length: 12 }, (_, m) => new Date(2026, m, 1).toLocaleString("en-US", { month: "long" }));

function closeCalendar() {
  document.querySelectorAll(".mini-cal").forEach((pop) => pop.remove());
}

function openCalendar(field) {
  // Small month calendar in the app's colors: weekends shaded, arrows and month and year lists to move around.
  closeCalendar();
  const pop = document.createElement("div");
  pop.className = "mini-cal";
  field.parentElement.append(pop);
  let month = (parseDay8(field.value) || today()).slice(0, 7);
  const draw = () => {
    const first = `${month}-01`;
    const [year, monthIndex] = [Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1];
    const picked = parseDay8(field.value);
    const gridStart = weekStart(first);
    const last = isoDate(new Date(year, monthIndex + 1, 0));
    const count = daysBetween(gridStart, addDays(weekStart(last), 6)) + 1;
    const thisYear = Number(today().slice(0, 4));
    const years = [...new Set([...Array.from({ length: 9 }, (_, i) => thisYear - 3 + i), year])].sort((a, b) => a - b);
    pop.innerHTML = `<div class="mc-head">
        <button type="button" class="mc-arrow" data-mc-move="-1" title="Previous month" aria-label="Previous month"><span aria-hidden="true"></span></button>
        <select class="field mc-month" aria-label="Month">${MONTHS.map((name, i) => `<option value="${i}" ${i === monthIndex ? "selected" : ""}>${name}</option>`).join("")}</select>
        <select class="field mc-year" aria-label="Year">${years.map((y) => `<option ${y === year ? "selected" : ""}>${y}</option>`).join("")}</select>
        <button type="button" class="mc-arrow next" data-mc-move="1" title="Next month" aria-label="Next month"><span aria-hidden="true"></span></button>
      </div>
      <div class="mc-grid">${["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((w, i) => `<div class="mc-dow ${i > 4 ? "weekend" : ""}">${w}</div>`).join("")}
        ${Array.from({ length: count }, (_, n) => {
          const day = addDays(gridStart, n);
          const weekend = n % 7 > 4;
          return `<button type="button" class="mc-day ${weekend ? "weekend" : ""} ${day.slice(0, 7) !== month ? "outside" : ""} ${day === today() ? "today" : ""}"
            data-pick-day="${day}" aria-pressed="${day === picked}" aria-label="${fullDate(day)}">${Number(day.slice(8))}</button>`;
        }).join("")}</div>
      <div class="mc-foot"><button type="button" class="mc-today" data-pick-day="${today()}">Today</button></div>`;
    // Opens upwards when there is more room above than below.
    pop.classList.remove("up", "flip-x");
    pop.style.marginTop = pop.style.marginBottom = "";
    const box = field.getBoundingClientRect();
    if (box.bottom + pop.offsetHeight + 12 > innerHeight && box.top > innerHeight - box.bottom) pop.classList.add("up");
    // Never cut off: nudged back inside the window if it still sticks out.
    const r = pop.getBoundingClientRect();
    const up = pop.classList.contains("up");
    if (r.bottom > innerHeight - 8) pop.style[up ? "marginBottom" : "marginTop"] = `${(up ? 1 : -1) * (r.bottom - innerHeight + 8)}px`;
    if (r.top < 8) pop.style[up ? "marginBottom" : "marginTop"] = `${(up ? -1 : 1) * (8 - r.top)}px`;
    if (r.right > innerWidth - 8) pop.classList.add("flip-x");
  };
  pop.addEventListener("click", (e) => {
    e.stopPropagation();
    const move = e.target.closest("[data-mc-move]")?.dataset.mcMove;
    if (move) {
      const d = parseDay(`${month}-01`);
      month = isoDate(new Date(d.getFullYear(), d.getMonth() + Number(move), 1)).slice(0, 7);
      return draw();
    }
    const day = e.target.closest("[data-pick-day]")?.dataset.pickDay;
    if (day) {
      // The calendar stays open, showing the new choice, until you click somewhere else.
      field.value = fullDate(day);
      field.dispatchEvent(new Event("input", { bubbles: true }));
      month = day.slice(0, 7);
      draw();
    }
  });
  pop.addEventListener("change", (e) => {
    e.stopPropagation();
    month = `${pop.querySelector(".mc-year").value}-${pad(Number(pop.querySelector(".mc-month").value) + 1)}`;
    draw();
  });
  draw();
}
document.addEventListener("click", (e) => {
  const field = e.target.closest(".date-field > .field");
  if (field) {
    if (!field.parentElement.querySelector(".mini-cal")) openCalendar(field);
    return;
  }
  if (!e.target.closest(".mini-cal")) closeCalendar();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && document.querySelector(".mini-cal")) {
    e.preventDefault();
    closeCalendar();
  }
}, true);
dialog.addEventListener("close", closeCalendar);

function partRow(p, i) {
  // Each task of a switched work block: its start (editable, except the first) and its end, which is where the
  // next task starts, or where the block ends.
  return `<div class="part-row" data-task-id="${esc(p.task_id ?? "")}">
    <input class="field part-at" value="${p.at ? hhmm(p.at) : ""}" aria-label="From" ${i === 0 ? "disabled" : ""}>
    <span class="part-to" aria-label="To">${p.to ? `to ${hhmm(p.to)}` : ""}</span>
    <input class="field part-name" value="${esc(p.task ?? "")}" aria-label="Task">
    ${picker("subjects", "subject", p.subject ?? "", `p${i}-`)}${picker("categories", "category", p.category ?? "", `p${i}-`)}
    ${i === 0 ? "<span></span>" : '<button type="button" class="btn icon" data-remove-part title="Delete this task" aria-label="Delete this task">🗑️</button>'}</div>`;
}

function editSession(row) {
  const minutes = (s) => String(Math.round(s / 60));
  const mixed = row.parts?.length > 1;
  const link = { name: row.task ?? "", id: row.task_id ?? "" };
  formDialog("Edit session", [
    ...(mixed ? [["parts", "Tasks", partsOf(row), { parts: true }]] : [
      ["task", "Task", row.task, { suggest: true }],
      ["subject", "Subject", row.subject, { picker: "subjects" }],
      ["category", "Category", row.category, { picker: "categories" }]]),
    ["start", "Started", dateTimeText(row.start)],
    ["end", "Ended", dateTimeText(row.end)],
    ["actual", "Work minutes", minutes(row.actual)],
    ["breaks", "Breaks", row.breaks ?? [], { breaks: true }],
    ["notes", "Notes", row.notes],
  ], (v) => {
    const problems = [];
    const start = v.start === dateTimeText(row.start) ? row.start : parseDateTime(v.start);
    const end = v.end === dateTimeText(row.end) ? row.end : parseDateTime(v.end);
    if (start === null) problems.push("Started: enter DD/MM/YYYY HH:MM.");
    if (end === null) problems.push("Ended: enter DD/MM/YYYY HH:MM.");
    const actual = Number(v.actual) * 60;
    if (!(actual >= 0)) problems.push("Work minutes: enter a number, 0 or more.");
    // Breaks left as they were keep their exact seconds; only retyped ones are read again.
    const breakText = (list) => JSON.stringify(list.map(([a, b]) => [typeof a === "number" ? hhmm(a) : a, typeof b === "number" ? hhmm(b) : b]));
    const sameBreaks = start === row.start && breakText(v.breaks) === breakText(row.breaks ?? []);
    const breaks = start === null || end === null ? [] : sameBreaks ? (row.breaks ?? []) : readBreaks(v.breaks, start, end + 3 * 3600, problems);
    const typed = v.actual !== minutes(row.actual);
    if (start !== null && end !== null && (end < start || (typed && actual > end - start + 60))) {
      problems.push("The end must be after the start and leave room for the work minutes.");
    }
    let parts = null;
    if (mixed && start !== null && end !== null) {
      // Each task starts at its time on the block's day; the first starts with the block.
      parts = v.parts.map((p, i) => {
        if (i === 0) return { ...p, at: start };
        const m = minutesOf(p.at);
        if (m === null) { problems.push("Tasks: enter each start time as HH:MM."); return null; }
        const at = stampOn(start, m);
        if (at <= start || at >= end) { problems.push(`Tasks: ${p.at} is outside the work block.`); return null; }
        return { ...p, at };
      }).filter(Boolean).sort((a, b) => a.at - b.at);
    }
    if (problems.length) return problems;
    // Pauses move with the block only when the whole block moves; otherwise they stay at their own times.
    const shift = start - row.start === end - row.end ? start - row.start : 0;
    const pauses = row.pauses.map(([a, b]) => [a + shift, (b ?? row.end) + shift]);
    const changedBreaks = !sameBreaks;
    const changedSpan = start !== row.start || end !== row.end;
    // Moving or deleting a break, or the start or end, recalculates the work minutes unless you typed them.
    // Only time inside the block counts, and a pause overlapping a break is not taken off twice.
    const measured = Math.max(0, end - start - insideSpan(mergeSpans([...pauses, ...breaks]), start, end));
    Object.assign(row, {
      ...(mixed ? {} : { task: v.task.trim(), subject: v.subject, category: v.category, task_id: v.task.trim() === link.name ? link.id : "" }),
      start, end, notes: v.notes, pauses, breaks,
      actual: typed ? actual : changedBreaks || changedSpan ? measured : row.actual,
      break_seconds: breaks.reduce((sum, [a, b]) => sum + b - a, 0),
    });
    if (mixed) {
      // The block keeps its tasks and is named after the one with the most work time.
      if (parts.length > 1) {
        row.parts = parts;
        const longest = partsOf(row).reduce((a, b) => (b.work > a.work ? b : a));
        Object.assign(row, { task: longest.task, subject: longest.subject, category: longest.category, task_id: longest.task_id });
      } else {
        delete row.parts;
        Object.assign(row, { task: parts[0].task, subject: parts[0].subject, category: parts[0].category, task_id: parts[0].task_id });
      }
    }
    return [];
  }, () => { data().sessions.splice(data().sessions.indexOf(row), 1); },
  timer.lastSession()?.id === row.id ? { label: "Continue this work", run: askToContinue } : null);
  taskSuggestions(link);
  const partList = dialog.querySelector("#f-parts");
  if (partList) {
    const ends = () => {
      const rows = [...partList.querySelectorAll(".part-row")];
      const blockEnd = (/(\d{1,2}:\d{2})\s*$/.exec(dialog.querySelector("#f-end")?.value ?? "") ?? [])[1] ?? "";
      rows.forEach((r, n) => {
        const next = rows[n + 1]?.querySelector(".part-at").value.trim() ?? blockEnd;
        r.querySelector(".part-to").textContent = next ? `to ${next}` : "";
      });
    };
    partList.addEventListener("input", ends);
    partList.addEventListener("click", () => setTimeout(ends, 0));
    dialog.querySelector("#f-end")?.addEventListener("input", ends);
    ends();
  }
}

const WEEKDAYS = ["M", "T", "W", "T", "F", "S", "S"];
const REPEATS = { Once: "Once", Daily: "Every day", "Every 2 days": "Every 2 days", Weekdays: "Weekdays", Weekends: "Weekends", Days: "Pick days" };

function minutesOf(text) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  return match && Number(match[1]) < 24 && Number(match[2]) < 60 ? Number(match[1]) * 60 + Number(match[2]) : null;
}

function clockOf(minutes) {
  minutes = ((minutes % 1440) + 1440) % 1440;
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

function deletePlan(plan, day) {
  // Like Google Calendar: a repeating block asks how much to delete.
  const remove = () => data().plans.splice(data().plans.indexOf(plan), 1);
  const finish = (message) => { timer.save(); dialog.close(); setNotice(message); render(); };
  if (plan.repeat === "Once" || !day) {
    askConfirm("Delete this work block?").then((yes) => {
      if (yes) { remove(); finish("Work block deleted."); }
    });
    return;
  }
  dialog.innerHTML = `<form method="dialog">
    <div class="row"><h2>Delete repeating work block</h2><span class="spacer"></span>
      <button class="btn icon" value="cancel" title="Close" aria-label="Close">✕</button></div>
    <div class="delete-choices">
      <button class="btn" value="one">This one only</button>
      <button class="btn" value="after">This and all after</button>
      <button class="btn" value="all">All of them</button>
    </div></form>`;
  dialog.querySelector("form").addEventListener("submit", (event) => {
    const choice = event.submitter?.value;
    if (!["one", "after", "all"].includes(choice)) return;
    event.preventDefault();
    const first = plan.when.split(" ")[0];
    if (choice === "one") {
      plan.skip = [...new Set([...(plan.skip ?? []), day])];
      return finish(`Work block on ${fullDate(day)} deleted.`);
    }
    if (choice === "after" && day > first) {
      plan.until = addDays(day, -1);
      return finish(`Work blocks from ${fullDate(day)} on deleted.`);
    }
    remove();
    finish("All repeats of this work block deleted.");
  });
  if (!dialog.open) dialog.showModal();
}

function openPlan(key) {
  // key is "<plan id>/<day>" for the occurrence that was clicked.
  const [id, day] = key.split("/");
  const plan = data().plans.find((p) => p.id === id);
  if (plan) editPlan(plan, null, day);
}

function editPlan(plan, when, occurrenceDay) {
  const existing = Boolean(plan);
  plan ??= { when: when ?? `${ui.day} 09:00`, task: "", subject: "", category: "", duration: 3600, repeat: "Once" };
  const [day, time] = plan.when.split(" ");
  const originWeekday = (parseDay(day).getDay() + 6) % 7;
  let days = planDays(plan, originWeekday);
  if (plan.repeat === "Weekly") days = [originWeekday];
  const repeat = plan.repeat === "Weekly" ? "Days" : plan.repeat;
  const startMinutes = minutesOf(time) ?? 540;
  dialog.innerHTML = `<form method="dialog" class="plan-form">
    <div class="row"><h2>${existing ? "Edit work block" : "Schedule work block"}</h2><span class="spacer"></span>
      <button class="btn icon" value="cancel" title="Close" aria-label="Close">✕</button></div>
    <div class="errors" id="errors"></div>
    <div class="grid">
      <label for="f-task">Task</label><input class="field" id="f-task" name="task" value="${esc(plan.task)}">
      <label id="plan-subject-label">Subject</label>${picker("subjects", "subject", plan.subject, "plan-")}
      <label id="plan-category-label">Category</label>${picker("categories", "category", plan.category, "plan-")}
      <label for="f-day">Date</label>${dateField("f-day", "day", day)}
      <label for="f-start">Time</label>
      <div class="time-range"><input class="field" id="f-start" name="start" value="${clockOf(startMinutes)}" aria-label="Start time">
        <span>to</span><input class="field" id="f-end" name="end" value="${clockOf(startMinutes + Math.round(plan.duration / 60))}" aria-label="End time"></div>
      <label for="f-repeat">Repeat</label>
      <select class="field" id="f-repeat" name="repeat">${Object.entries(REPEATS).map(([value, label]) =>
        `<option value="${value}" ${value === repeat ? "selected" : ""}>${label}</option>`).join("")}</select>
      <span></span><div class="week-strip" id="week-strip" role="group" aria-label="Repeat on">${WEEKDAYS.map((letter, i) =>
        `<button type="button" class="day-toggle" data-weekday="${i}" aria-pressed="${days.includes(i)}"
          aria-label="${["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"][i]}">${letter}</button>`).join("")}</div>
    </div>
    <div class="row">
      ${existing ? '<button class="btn icon" value="delete" title="Delete" aria-label="Delete">🗑️</button>' : ""}
      <span class="spacer"></span><button class="btn primary" value="save">Save</button>
    </div></form>`;
  const form = dialog.querySelector("form");
  bindPickers(form);
  const strip = form.querySelector("#week-strip");
  const repeatBox = form.querySelector("#f-repeat");
  const repeatValue = () => repeatBox.value;
  const setRepeat = (value) => { repeatBox.value = value; };
  const presets = { Daily: [0, 1, 2, 3, 4, 5, 6], Weekdays: [0, 1, 2, 3, 4], Weekends: [5, 6] };
  const showStrip = () => {
    strip.hidden = ["Once", "Every 2 days"].includes(repeatValue());
    strip.previousElementSibling.hidden = strip.hidden;
  };
  repeatBox.onchange = () => {
    const preset = presets[repeatValue()];
    if (preset) days = [...preset];
    if (repeatValue() === "Days" && !days.length) days = [originWeekday];
    strip.querySelectorAll("[data-weekday]").forEach((b) => b.setAttribute("aria-pressed", String(days.includes(Number(b.dataset.weekday)))));
    showStrip();
  };
  strip.onclick = (e) => {
    const button = e.target.closest("[data-weekday]");
    if (!button) return;
    const weekday = Number(button.dataset.weekday);
    days = days.includes(weekday) ? days.filter((d) => d !== weekday) : [...days, weekday].sort();
    button.setAttribute("aria-pressed", String(days.includes(weekday)));
    // A tapped set that matches a preset shows that name.
    setRepeat(Object.entries(presets).find(([, set]) => set.join() === days.join())?.[0] ?? "Days");
    showStrip();
  };
  // Moving the start keeps the length; the default length is one hour.
  let length = Math.round(plan.duration / 60);
  form.start.oninput = () => {
    const from = minutesOf(form.start.value);
    if (from !== null) form.end.value = clockOf(from + length);
  };
  form.end.oninput = () => {
    const from = minutesOf(form.start.value);
    const to = minutesOf(form.end.value);
    if (from !== null && to !== null && to > from) length = to - from;
  };
  showStrip();
  form.addEventListener("submit", (event) => {
    const choice = event.submitter?.value;
    if (choice === "cancel" || !choice) return;
    event.preventDefault();
    if (choice === "delete") {
      deletePlan(plan, occurrenceDay);
      return;
    } else {
      const problems = [];
      const from = minutesOf(form.start.value);
      const to = minutesOf(form.end.value);
      const stamp = from === null ? null : parseDateTime(`${form.day.value} ${clockOf(from)}`);
      if (stamp === null) problems.push("Date and start: enter DD/MM/YYYY and HH:MM.");
      if (to === null || (from !== null && to <= from)) problems.push("End: enter a time after the start, as HH:MM.");
      if (repeatValue() === "Days" && !days.length) problems.push("Repeat: pick at least one day.");
      if (problems.length) {
        form.querySelector("#errors").innerHTML = problems.map(esc).join("<br>");
        return;
      }
      Object.assign(plan, { task: form.task.value.trim(), subject: form.querySelector("#plan-subject").dataset.value,
        category: form.querySelector("#plan-category").dataset.value, duration: (to - from) * 60, repeat: repeatValue(), when: `${localDay(stamp)} ${hhmm(stamp)}` });
      if (plan.repeat === "Days") plan.days = [...days];
      else delete plan.days;
      if (!existing) data().plans.push({ id: uid(), ...plan });
    }
    timer.save();
    dialog.close();
    render();
  });
  dialog.showModal();
}

// ---------- tasks ----------

function categoryRank(id) {
  // Priority on the same due date follows the order of the Categories list (drag to change it).
  // A subcategory ranks with its main category, and a category ranks where its name first appears,
  // so a second category with the same name never drops a task to the bottom.
  const items = data().categories;
  const item = items.find((c) => c.id === id);
  if (!item) return 1e9;
  const main = items.find((c) => c.id === item.parent) ?? item;
  const named = items.findIndex((c) => !c.parent && c.name.trim().toLowerCase() === main.name.trim().toLowerCase());
  return (named < 0 ? items.indexOf(main) : named) * 1000 + (item === main ? 0 : 1 + items.indexOf(item));
}

function dueText(iso) {
  if (!iso) return "";
  const d = parseDay(iso);
  return `${d.toLocaleString("en-GB", { weekday: "short" })} ${iso.slice(8)}/${iso.slice(5, 7)}`;
}

function taskLine(t) {
  const subject = data().subjects.find((s) => s.id === t.subject);
  const category = data().categories.find((c) => c.id === t.category);
  return `${subject ? tag(subject, "subjects") : ""}<b class="task-name">${esc(t.name)}</b>${category ? tag(category, "categories") : ""}`;
}

function subView(task, sub) {
  // A subtask is a task of its own; a subject, type or due date it never had is the parent's.
  return { notes: "", ...sub, subject: sub.subject ?? task.subject, category: sub.category ?? task.category, due: sub.due ?? task.due };
}

function taskCells(t, check) {
  const overdue = !t.done && t.due && t.due < today();
  const subject = data().subjects.find((s) => s.id === t.subject);
  const category = data().categories.find((c) => c.id === t.category);
  const due = dueLabel(t.due, today());
  const compactDue = due.replace(/\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\w+/g, "$1");
  const phoneDue = t.due && /\d/.test(due) ? fullDate(t.due) : compactDue;
  return `<input type="checkbox" class="switch tc-check" ${check} ${t.done ? "checked" : ""} aria-label="Done">
    <div class="tc-subject" title="${subject ? esc(itemLabel("subjects", subject.id)) : ""}">${subject ? tag(subject, "subjects") : ""}</div>
    <div class="tc-name" title="${esc(t.name)}"><b class="task-name">${esc(t.name)}</b></div>
    <div class="tc-type">${category ? `<span class="type-full">${tag(category, "categories")}</span><span class="type-short">${tag(category)}</span>` : ""}</div>
    <div class="tc-due task-due ${overdue ? "overdue" : ""}" title="${t.due ? fullDate(t.due) : ""}"><span class="task-due-full">${esc(due)}</span><span class="task-due-short">${esc(phoneDue)}</span></div>
    <div class="tc-notes muted">${esc(t.notes ?? "")}</div>`;
}

function taskRow(t) {
  return `<div class="card task-row editable ${t.done ? "done" : ""}" data-task="${esc(t.id)}" title="Double-click to edit">${taskCells(t, "data-done")}</div>`
    + (t.subtasks ?? []).map((s) => `<div class="card task-row subtask-row editable ${s.done ? "done" : ""}" data-task="${esc(t.id)}" data-sub="${esc(s.id)}"
      title="Double-click to edit">${taskCells(subView(t, s), "data-sub-done")}</div>`).join("");
}

function inToDo(t) {
  // A ticked task stays in To do until its due date has passed.
  return !t.done || Boolean(t.due && t.due >= today());
}

function tasksView() {
  ui.taskView ??= "To do";
  const tasks = data().tasks.filter((t) => (ui.taskView === "Done" ? t.done : inToDo(t)));
  const body = ui.taskView === "Done"
    ? [...tasks].sort((a, b) => (b.due || "").localeCompare(a.due || "")).map(taskRow).join("")
    : taskGroups(tasks, today(), categoryRank).map((g) => `<h3 class="history-day">${g.label}</h3>${g.tasks.map(taskRow).join("")}`).join("");
  // Subject is as wide as the longest subject actually shown.
  const shown = new Set(tasks.flatMap((t) => [t.subject, ...(t.subtasks ?? []).map((s) => subView(t, s).subject)]));
  const widths = `--c-subject:${measureWidth(data().subjects.filter((s) => shown.has(s.id)).map((s) => itemLabel("subjects", s.id)), 34)}px;`
    + `--c-type:${measureWidth(data().categories.map((c) => itemLabel("categories", c.id)), 34)}px`;
  main.innerHTML = `<div class="tasks-page" style="${widths}"><div class="row tasks-head"><h1 style="margin:0">Tasks</h1>
      <div class="calendar-views" role="group" aria-label="Show">${["To do", "Done"].map((v) =>
        `<button class="view-button" data-task-view="${v}" aria-pressed="${v === ui.taskView}">${v}</button>`).join("")}</div>
      <span class="spacer"></span>
      <button class="btn primary" id="add-task">+ Task</button></div>
    <div class="task-row task-head"><span></span><span>Subject</span><span>Name</span><span>Type</span><span>Due</span><span>Notes</span></div>
    <div id="task-list">${body || `<p class="muted">${ui.taskView === "Done" ? "Nothing done yet." : "No open tasks."}</p>`}</div></div>`;
  main.querySelector(".tasks-head").addEventListener("click", (e) => {
    const view = e.target.closest("[data-task-view]")?.dataset.taskView;
    if (view) { ui.taskView = view; tasksView(); }
  });
  main.querySelector("#add-task").onclick = () => editTask();
  const list = main.querySelector("#task-list");
  list.addEventListener("change", (e) => {
    if (e.target.matches("[data-sub-done]")) {
      const row = e.target.closest("[data-sub]");
      const sub = data().tasks.find((x) => x.id === row.dataset.task)?.subtasks?.find((s) => s.id === row.dataset.sub);
      if (!sub) return;
      sub.done = e.target.checked;
      timer.save();
      setNotice(sub.done ? `${sub.name} done.` : `${sub.name} moved back to To do.`);
      tasksView();
      return;
    }
    if (!e.target.matches("[data-done]")) return;
    const t = data().tasks.find((x) => x.id === e.target.closest("[data-task]").dataset.task);
    Object.assign(t, { done: e.target.checked, done_at: e.target.checked ? Date.now() / 1000 : null });
    timer.save();
    setNotice(!e.target.checked ? `${t.name} moved back to To do.`
      : inToDo(t) ? `${t.name} done. It stays here until its due date has passed.` : `${t.name} done.`);
    tasksView();
  });
  list.addEventListener("dblclick", (e) => {
    if (e.target.closest("input")) return;
    const row = e.target.closest("[data-task]");
    const task = data().tasks.find((t) => t.id === row?.dataset.task);
    if (!task) return;
    const sub = task.subtasks?.find((s) => s.id === row.dataset.sub);
    if (sub) editSubtask(task, sub);
    else editTask(task);
  });
}

function editSubtask(task, sub) {
  const shown = subView(task, sub);
  formDialog("Edit subtask", [
    ["name", "Subtask", shown.name],
    ["subject", "Subject", shown.subject, { picker: "subjects" }],
    ["category", "Type", shown.category, { picker: "categories" }],
    ["due", "Due", shown.due, { date: true }],
    ["notes", "Notes", shown.notes],
  ], (v) => {
    const problems = [];
    if (!v.name.trim()) problems.push("Subtask: enter a name.");
    const due = v.due.trim() ? parseDay8(v.due) : "";
    if (due === null) problems.push("Due: enter a date as DD/MM/YYYY.");
    if (problems.length) return problems;
    Object.assign(sub, { name: v.name.trim(), subject: v.subject, category: v.category, due, notes: v.notes.trim() });
    return [];
  }, () => { task.subtasks.splice(task.subtasks.indexOf(sub), 1); });
}

function parseDay8(text) {
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(text.trim());
  if (!m) return null;
  const date = new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
  return date.getDate() === Number(m[1]) ? isoDate(date) : null;
}

function editTask(task) {
  const existing = Boolean(task);
  task ??= { name: "", subject: "", category: "", due: today(), notes: "", done: false };
  formDialog(existing ? "Edit task" : "New task", [
    ["name", "Task", task.name],
    ["subject", "Subject", task.subject, { picker: "subjects" }],
    ["category", "Type", task.category, { picker: "categories" }],
    ["due", "Due", task.due, { date: true }],
    ["notes", "Notes", task.notes],
    ["subtasks", "Subtasks", (task.subtasks ?? []).map((s) => subView(task, s)), { subtasks: true }],
  ], (v) => {
    const problems = [];
    if (!v.name.trim()) problems.push("Task: enter a name.");
    const due = v.due.trim() ? parseDay8(v.due) : "";
    for (const sub of v.subtasks) {
      sub.due = sub.dueText ? parseDay8(sub.dueText) : "";
      if (sub.due === null) problems.push(`Subtask ${sub.name}: enter the due date as DD/MM/YYYY.`);
    }
    if (due === null) problems.push("Due: enter a date as DD/MM/YYYY.");
    if (problems.length) return problems;
    // Subtasks keep their notes; their name, done, subject, type and due date come from the rows.
    const subtasks = v.subtasks.map(({ dueText, ...s }) => ({ notes: "", ...task.subtasks?.find((x) => x.id === s.id), ...s }));
    Object.assign(task, { name: v.name.trim(), subject: v.subject, category: v.category, due, notes: v.notes.trim(), subtasks });
    if (!existing) data().tasks.push({ id: uid(), ...task });
    return [];
  }, existing ? () => { data().tasks.splice(data().tasks.indexOf(task), 1); } : null);
}

function importNotion(text) {
  // One-time import of a Notion database export. Subjects and types are matched by name or added.
  let rows;
  try { rows = notionTasks(text); } catch (error) { return setNotice(`Import failed: ${error.message}`); }
  if (!rows.length) return setNotice("Import failed: no tasks found in that file.");
  const lookup = (kind, name, color) => {
    if (!name) return "";
    let item = data()[kind].find((i) => i.name.toLowerCase() === name.toLowerCase());
    if (!item) {
      item = { id: uid(), name, color: color ?? COLORS[data()[kind].length % COLORS.length] };
      data()[kind].push(item);
      created.add(name);
    }
    return item.id;
  };
  const created = new Set();
  const subjects = new Map(rows.map((r) => [r.subject, lookup("subjects", r.subject)]));
  rows.flatMap((r) => r.types).forEach((t) => lookup("categories", t, TYPE_COLORS[t]));
  if (TYPE_ORDER.some((t) => created.has(t))) {
    // New types start in the usual priority order: Summative, Formative, Homework, Project, Catch-up.
    const rank = (c) => { const i = TYPE_ORDER.findIndex((t) => t.toLowerCase() === c.name.toLowerCase()); return i < 0 ? 99 : i; };
    data().categories.sort((a, b) => rank(a) - rank(b));
  }
  let added = 0;
  let skipped = 0;
  for (const r of rows) {
    const subject = subjects.get(r.subject) ?? "";
    // With several types, the highest-priority one becomes the task's type.
    const category = r.types.map((t) => lookup("categories", t)).sort((a, b) => categoryRank(a) - categoryRank(b))[0] ?? "";
    if (data().tasks.some((t) => t.name === r.name && t.subject === subject && t.due === r.due)) { skipped++; continue; }
    data().tasks.push({ id: uid(), name: r.name, subject, category, due: r.due, notes: r.notes, done: r.done,
      done_at: r.done ? Date.now() / 1000 : null });
    added++;
  }
  timer.save();
  setNotice(`Imported ${added} tasks${skipped ? `, ${skipped} were already here` : ""}.`);
  render();
}

// ---------- calendar ----------

function calendarFilter() {
  return ui.calView ?? (matchMedia("(max-width: 760px)").matches ? "Deadlines" : "Both");
}

function calendarView() {
  const span = ui.span;
  // On a phone, Week shows three days at a time so each column has room.
  const narrow = matchMedia("(max-width: 600px)").matches;
  const first = span === "Week" ? (narrow ? ui.day : weekStart(ui.day)) : ui.day;
  const days = Array.from({ length: span === "Week" ? (narrow ? 3 : 7) : 1 }, (_, index) => addDays(first, index));
  const date = parseDay(ui.day);
  const title = span === "Month" ? date.toLocaleString("en-GB", { month: "long", year: "numeric" })
    : span === "Week" ? `${fullDate(first).slice(0, first.slice(0, 4) === days.at(-1).slice(0, 4) ? 5 : 10)}–${fullDate(days.at(-1))}`
    : `${date.toLocaleString("en-GB", { weekday: "short" })} ${fullDate(ui.day)}`;
  const current = { Day: "Go to today", Week: "Go to this week", Month: "Go to this month" }[span];
  const rest = data().rests.includes(ui.day);
  main.innerHTML = `<div class="calendar-controls" id="cal-controls">
      <div class="calendar-period">
        <button class="btn interval-arrow" data-move="-1" aria-label="Previous ${span.toLowerCase()}" title="Previous ${span.toLowerCase()}"><span aria-hidden="true"></span></button>
        <h1 class="period-title" title="${title}">${title}</h1>
        <button class="btn interval-arrow" data-move="1" aria-label="Next ${span.toLowerCase()}" title="Next ${span.toLowerCase()}"><span aria-hidden="true"></span></button>
        <div class="calendar-views" role="group" aria-label="Calendar view">
          ${["Day", "Week", "Month"].map((view) => `<button class="view-button" data-span="${view}" aria-pressed="${view === span}">${view === "Week" && narrow ? "3 days" : view}</button>`).join("")}
        </div>
        <div class="calendar-views"><button class="view-button calendar-now" data-move="0" aria-label="${current}" title="${current}">Now</button></div>
      </div>
      <div class="calendar-options">
        <div class="calendar-views" role="group" aria-label="Show">
          ${["Both", "Work", "Deadlines"].map((v) => `<button class="view-button" data-cal-view="${v}" aria-pressed="${v === (calendarFilter())}">${v}</button>`).join("")}
        </div>
        <div class="calendar-actions">
          ${span === "Day" ? `<div class="calendar-views"><button class="view-button rest-button" data-rest aria-pressed="${rest}" title="${rest ? "Remove rest day" : "Mark as a rest day"}">Rest day</button></div>` : ""}
          <div class="calendar-views"><button class="view-button schedule-button" data-plan aria-label="Schedule a work block" title="Schedule a work block"><span class="plus-icon" aria-hidden="true"></span><span class="schedule-label">Schedule</span></button></div>
        </div>
      </div>
    </div>
    <div id="cal-body"></div>`;
  main.querySelector("#cal-controls").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.span) { ui.span = b.dataset.span; render(); }
    if (b.dataset.calView) { ui.calView = b.dataset.calView; render(); }
    if (b.dataset.move !== undefined) moveDate(Number(b.dataset.move));
    if ("rest" in b.dataset) toggleRest();
    if ("plan" in b.dataset) editPlan();
  });
  main.querySelector("#cal-body").addEventListener("dblclick", (e) => {
    if (e.target.closest(".chip-check")) return;
    const id = e.target.closest("[data-open-task]")?.dataset.openTask;
    if (id) { e.stopPropagation(); editTask(data().tasks.find((t) => t.id === id)); }
  });
  if (span === "Month") {
    monthView();
    const grid = main.querySelector(".month");
    const fitMonth = () => grid.style.setProperty("--month-height", `${window.innerHeight - grid.offsetTop - 16}px`);
    fitMonth();
    window.onresize = fitMonth;
  } else timeline(days);
}

// Calendar: a two-finger sideways swipe on a touchpad moves one month, week or day.
const swipe = { total: 0, until: 0, reset: 0 };
document.addEventListener("wheel", (e) => {
  if (ui.page !== "Calendar" || dialog.open || Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
  e.preventDefault();
  const now = Date.now();
  if (now < swipe.until) return;
  clearTimeout(swipe.reset);
  swipe.reset = setTimeout(() => { swipe.total = 0; }, 200);
  swipe.total += e.deltaX;
  if (Math.abs(swipe.total) < 80) return;
  moveDate(swipe.total > 0 ? 1 : -1);
  swipe.total = 0;
  // One swipe moves once: the rest of the same gesture is ignored.
  swipe.until = now + 700;
}, { passive: false });

function moveDate(direction) {
  if (direction === 0) ui.day = today();
  else if (ui.span === "Month") {
    const d = parseDay(ui.day);
    ui.day = isoDate(new Date(d.getFullYear(), d.getMonth() + direction, 1));
  } else ui.day = addDays(ui.day, direction * (ui.span === "Week" ? (matchMedia("(max-width: 600px)").matches ? 3 : 7) : 1));
  render();
}

function toggleRest() {
  const rests = data().rests;
  if (rests.includes(ui.day)) rests.splice(rests.indexOf(ui.day), 1);
  else rests.push(ui.day);
  timer.save();
  render();
}

function openDay(day) {
  ui.day = day;
  ui.span = "Day";
  render();
}

function shortTime(seconds) {
  // Month days on a phone: "45m" or "1h10", short enough to sit under the date.
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h${pad(minutes % 60)}`;
}

function monthView() {
  const d = parseDay(ui.day);
  const first = isoDate(new Date(d.getFullYear(), d.getMonth(), 1));
  const count = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  const last = addDays(first, count - 1);
  const totals = dailyTotals(liveSessions());
  const plans = occurrences(data(), first, last).sort((a, b) => a.start - b.start);
  const upcoming = occurrences(data(), today(), addDays(today(), 6))
    .filter((p) => !p.done && p.start + p.duration >= Date.now() / 1000).sort((a, b) => a.start - b.start);
  const gridFirst = weekStart(first);
  const gridDays = daysBetween(gridFirst, addDays(weekStart(last), 6)) + 1;
  const show = calendarFilter();
  const gridPlans = occurrences(data(), gridFirst, addDays(gridFirst, gridDays - 1));
  const tiles = Array.from({ length: gridDays }, (_, n) => {
    const day = addDays(gridFirst, n);
    const outside = day < first || day > last;
    const seconds = show === "Deadlines" ? 0 : totals[day] ?? 0;
    const share = Math.min(1, seconds / goalOn(settings(), day));
    const scheduled = day >= today() && gridPlans.some((p) => localDay(p.start) === day && !p.done);
    // Worked days are sage green, deeper the closer they come to the daily goal; planned days a soft clay.
    const color = seconds ? `color-mix(in srgb, #9caf88 ${Math.round(20 + 22 * share)}%, var(--panel))`
      : scheduled ? "color-mix(in srgb, #c98b78 22%, var(--panel))" : "var(--panel)";
    const rest = data().rests.includes(day) ? '<span class="muted rest-mark">Rest</span>' : "";
    return `<div class="tile ${day === today() ? "today" : ""} ${seconds ? "worked" : ""} ${scheduled && !seconds ? "planned" : ""} ${outside ? "outside" : ""}" data-day="${day}"
      title="${seconds ? `${focusText(seconds)} worked` : scheduled ? "Planned" : ""}" style="background:${color}">
      <div class="n">${Number(day.slice(8))}${rest}</div>
      ${seconds ? `<div class="m"><span class="m-long">${focusText(seconds)}</span><span class="m-short">${shortTime(seconds)}</span></div>` : ""}${show === "Work" ? "" : dueChips(day, 3)}</div>`;
  }).join("");
  // Month history: focus time grouped by subject, by category and by activity.
  const bySubject = new Map();
  const byCategory = new Map();
  const byActivity = new Map();
  const add = (map, key, seconds) => map.set(key, (map.get(key) ?? 0) + seconds);
  for (const row of liveSessions()) {
    const seconds = Object.entries(dailyTotals([row])).filter(([day]) => day >= first && day <= last)
      .reduce((sum, [, v]) => sum + v, 0);
    if (!seconds) continue;
    const split = partsOf(row);
    if (split.length) split.forEach((p) => add(bySubject, p.subject ?? "", p.work * (seconds / (row.actual || 1))));
    else add(bySubject, row.subject ?? "", seconds);
    if (row.category) add(byCategory, row.category, seconds);
    add(byActivity, sessionTitle(row), seconds);
  }
  const subjectRow = (id) => data().subjects.find((s) => s.id === id) ?? { name: "Deleted subject", color: currentLook().muted };
  const history = activityRows(bySubject, subjectRow);
  document.getElementById("cal-body").innerHTML = `<div class="month">${["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((w) => `<div class="head">${w}</div>`).join("")}${tiles}</div>
    <h2>Activities</h2>
    ${history || '<p class="muted">No work time this month.</p>'}
    <h2>Planned blocks</h2>
    ${upcoming.length ? upcoming.map(planCard).join("") : '<p class="muted">Nothing planned for the next 7 days.</p>'}`;
  document.getElementById("cal-body").addEventListener("click", (e) => {
    if (e.target.closest(".chip-check")) return;
    const day = e.target.closest("[data-day]")?.dataset.day;
    if (day) openDay(day);
    const start = e.target.closest("[data-plan-start]")?.dataset.planStart;
    if (start) startPlan(upcoming.find((p) => p.key === start));
  });
  document.getElementById("cal-body").addEventListener("dblclick", (e) => {
    if (e.target.closest("button")) return;
    const planKey = e.target.closest("[data-plan-edit]")?.dataset.planEdit;
    if (planKey) openPlan(planKey);
    const activity = e.target.closest("[data-activity]");
    if (activity && !e.target.closest(".subject-sessions")) showSubjectSessions(activity, first, last);
  });
  document.getElementById("cal-body").addEventListener("click", (e) => {
    // One click on a combined subject shows or hides its levels (History - HL, History - SL).
    const family = e.target.closest("[data-family]");
    if (!family || e.detail > 1 || e.target.closest(".subject-sessions")) return;
    const members = family.parentElement.querySelector(`[data-members="${family.dataset.family}"]`);
    const open = family.getAttribute("aria-expanded") !== "true";
    family.setAttribute("aria-expanded", String(open));
    if (open) { members.classList.remove("closing"); members.hidden = false; }
    else { members.classList.add("closing"); setTimeout(() => { if (family.getAttribute("aria-expanded") !== "true") members.hidden = true; }, 280); }
  });
}

const LEVEL = /\s*[-–:]?\s*\b(HL|SL)(\s*\/\s*(HL|SL))?\s*$/i;

function levelFamily(id) {
  // History - HL and History - SL show as one "History" only when at least two levels exist as subjects
  // (or are grouped under one subject). A subject with a single level keeps its full name.
  const subjects = data().subjects;
  const baseOf = (x) => {
    const top = x.parent ? subjects.find((y) => y.id === x.parent) ?? x : x;
    return top.name.replace(LEVEL, "").trim() || top.name;
  };
  const subject = subjects.find((x) => x.id === id);
  if (!subject) return null;
  const base = baseOf(subject);
  return subjects.filter((x) => baseOf(x).toLowerCase() === base.toLowerCase()).length >= 2 ? base : null;
}

function activityRows(bySubject, subjectRow) {
  // Month, Activities: a subject split into levels (as subgroups, or named "History - HL" and "History - SL")
  // shows as one combined subject; one click shows each level's time.
  const families = new Map();
  for (const [id, seconds] of bySubject) {
    const combined = id ? levelFamily(id) : null;
    const base = combined ?? (id ? itemLabel("subjects", id) || subjectRow(id).name : "");
    const key = combined ? `family:${combined.toLowerCase()}` : `subject:${id}`;
    const family = families.get(key) ?? { base, members: [], total: 0 };
    family.members.push([id, seconds]);
    family.total += seconds;
    families.set(key, family);
  }
  const row = (id, seconds, extra = "") => `<div class="card editable" data-activity="${esc(id)}" ${extra}>
    <div class="grow">${id ? tag(subjectRow(id), "subjects") : '<span class="muted">No subject</span>'}</div><b>${focusText(seconds)}</b></div>`;
  return [...families.values()].sort((a, b) => b.total - a.total).map(({ base, members, total }, n) => {
    const only = members.length === 1 && (!members[0][0] || itemLabel("subjects", members[0][0]) === base);
    if (only) return row(members[0][0], members[0][1], 'title="Double-click to see each time"');
    const named = data().subjects.find((x) => !x.parent && x.name.trim().toLowerCase() === base.toLowerCase());
    const color = named?.color ?? subjectRow(members[0][0]).color;
    return `<div class="card editable activity-family" data-family="f${n}" data-activity="${esc(members.map(([id]) => id).join(","))}" aria-expanded="false"
        title="Click to see each level. Double-click to see each time"><span class="family-chevron" aria-hidden="true"></span>
        <div class="grow"><span class="tag" style="--pill:${esc(color)}">${esc(base)}</span></div><b>${focusText(total)}</b></div>
      <div class="activity-members" data-members="f${n}" hidden>${members.sort((a, b) => b[1] - a[1]).map(([id, seconds]) =>
        row(id, seconds, 'title="Double-click to see each time"')).join("")}</div>`;
  }).join("");
}

function planCard(plan) {
  const cat = categoryRow(plan.category);
  const missed = plan.start + plan.duration < Date.now() / 1000;
  const rest = data().rests.includes(localDay(plan.start));
  const status = plan.done ? "Completed" : rest ? "Rest day" : missed ? "Missed" : "Planned";
  return `<div class="card editable" data-plan-edit="${esc(plan.key)}" title="Double-click to edit"><div class="grow">
    <div class="title">${esc(sessionTitle(plan))}</div>
    <div><span class="swatch" style="background:${esc(cat.color)}"></span>${fullDate(localDay(plan.start))} ${hhmm(plan.start)} · ${focusText(plan.duration)} · ${esc(cat.name)} · ${status}</div></div>
    ${plan.done ? "" : `<button class="btn" data-plan-start="${esc(plan.key)}">START WORK</button>`}</div>`;
}

function startPlan(plan) {
  if (timer.state.phase !== "idle") {
    setNotice("Finish the current timer before starting a planned block.");
    return;
  }
  command("START FOCUS", { task: plan.task, subject: plan.subject ?? "", category: plan.category, duration: plan.duration, plan: plan.key });
  navigate("Timer");
}

function dueOn(day, keepPastDone = false) {
  // Tasks and subtasks due that day, done or not, in priority order. A task's subtasks follow it;
  // subtasks whose task is due another day come last. A subtask opens its task's editor.
  // In Month a done one leaves once its due date has passed; Week and Day keep showing it, ticked.
  const shown = (t) => t.due === day && (!t.done || keepPastDone || day >= today());
  const subsOf = (t) => sortTasks((t.subtasks ?? []).map((x) => ({ ...subView(t, x), open: t.id, ref: `${t.id}:${x.id}`, sub: true }))
    .filter(shown), categoryRank);
  const tasks = sortTasks(data().tasks.filter(shown), categoryRank);
  const others = data().tasks.filter((t) => !tasks.includes(t));
  return [...tasks.flatMap((t) => [{ ...t, ref: t.id }, ...subsOf(t)]), ...sortTasks(others.flatMap(subsOf), categoryRank)];
}

document.addEventListener("change", (e) => {
  // The small box on a deadline marks that task or subtask done, or not done.
  if (!e.target.matches(".chip-check")) return;
  const ref = taskRef(e.target.dataset.ref);
  if (!ref) return;
  Object.assign(ref.item, { done: e.target.checked, done_at: e.target.checked ? Date.now() / 1000 : null });
  timer.save();
  setNotice(e.target.checked ? `${ref.view.name} done.` : `${ref.view.name} is not done.`);
  render();
});

function dueChips(day, limit, keepPastDone = false) {
  // Tasks due that day, as small labels in the subject color, each with a done box.
  const due = dueOn(day, keepPastDone);
  const chip = (t) => `<div class="due-chip ${t.done ? "done" : ""} ${t.sub ? "sub" : ""}" data-open-task="${esc(t.open ?? t.id)}" style="--pill:${esc(rowColor(t))}"
    title="${esc(sessionTitle({ ...t, task: t.name }))}"><span class="chip-name">${esc(t.name)}</span>
    <input type="checkbox" class="chip-check" data-ref="${esc(t.ref)}" ${t.done ? "checked" : ""} aria-label="Done: ${esc(t.name)}"></div>`;
  return due.slice(0, limit).map(chip).join("") + (due.length > limit ? `<div class="due-more">+${due.length - limit} more</div>` : "");
}

function timeline(days) {
  // Google Calendar style columns. Busy hours get room; empty hours fold into thin bands.
  const windows = days.map((d) => dayWindow(d));
  const blocks = days.map((d) => dayBlocks(liveSessions(), d));
  const plans = days.map((d, i) => occurrences(data(), d, d).filter((p) => p.start >= windows[i][0] && p.start < windows[i][1]));
  const totals = { focus: 0, pause: 0, break: 0 };
  blocks.flat().forEach((b) => { totals[b.kind] += b.end - b.start; });
  const body = document.getElementById("cal-body");
  const show = calendarFilter();
  const anyDue = days.some((d) => dueOn(d, true).length);
  const phone = matchMedia("(max-width: 760px)").matches;
  const gutter = phone ? (show === "Deadlines" ? 0 : 36) : body.clientWidth < 720 ? 50 : 64;
  // In a week the day names head the deadline columns, once; the calendar below then has no second row of names.
  const heads = days.length > 1 && show !== "Work" && anyDue;
  const dueGrid = !anyDue ? "" : `<div class="due-grid" style="grid-template-columns:repeat(${days.length}, minmax(0, 1fr));padding:0 6px 0 ${gutter}px">${days.map((d) =>
    `<div class="due-day">${heads ? `<div class="due-head ${d === today() ? "today" : ""}" data-day="${d}">${dueText(d)}</div>` : ""}${dueChips(d, 99, true)}</div>`).join("")}</div>`;
  const legend = `<div class="legend calendar-legend">
        <span><span class="box" style="background:var(--focus);border-color:var(--focus)"></span>Work ${focusText(totals.focus)}</span>
        <span class="${totals.break ? "" : "zero-total"}"><span class="box" style="border-color:var(--break)"></span>Break ${focusText(totals.break)}</span>
      </div>`;
  if (show === "Deadlines") {
    body.innerHTML = dueGrid;
  } else {
    body.innerHTML = `${show === "Both" ? legend + dueGrid : legend}<div class="timeline" id="timeline"></div>`;
  }
  body.querySelector(".due-grid")?.addEventListener("click", (e) => {
    const day = e.target.closest(".due-head")?.dataset.day;
    if (day) openDay(day);
  });
  if (show === "Deadlines") return;
  const box = document.getElementById("timeline");
  const draw = () => drawTimeline(box, days, windows, blocks, plans, heads);
  draw();
  window.onresize = () => { if (document.getElementById("timeline") === box) draw(); };
}

function calmBlock(color, bands = []) {
  // A calm work block: a soft tint of the subject color with a thin stripe of the full color, and dark text.
  // Breaks are darker bands across the block at their real times, drawn under the text so nothing is covered.
  const base = `color-mix(in srgb, ${esc(color)} 58%, var(--panel))`;
  const rest = `color-mix(in srgb, ${esc(darker(color, 0.3))} 80%, var(--panel))`;
  const stops = bands.flatMap(([a, z]) => [`${base} ${a}px`, `${rest} ${a}px`, `${rest} ${z}px`, `${base} ${z}px`]);
  const fill = stops.length ? `linear-gradient(to bottom, ${base} 0, ${stops.join(", ")}, ${base} 100%)` : base;
  return `background:${fill};border-left:4px solid ${esc(color)};color:var(--ink)`;
}

function calmBreak(color) {
  // A break inside a block: a slightly deeper tint of the same subject color.
  return `color-mix(in srgb, ${esc(darker(color, 0.25))} 78%, var(--panel))`;
}

function drawTimeline(box, days, windows, blocks, plans, headsAbove = false) {
  const span = Math.round((windows[0][1] - windows[0][0]) / 3600);
  const width = box.clientWidth;
  const compact = width < 720;
  const phone = matchMedia("(max-width: 760px)").matches;
  const height = window.innerHeight - box.getBoundingClientRect().top - window.scrollY - (phone ? 16 : 64);
  const gutter = phone ? 36 : compact ? 50 : 64;
  const header = days.length > 1 && !headsAbove ? 30 : 0;
  const busy = new Set();
  days.forEach((_, i) => {
    const begin = windows[i][0];
    const spans = [...blocks[i].map((b) => [b.start, b.end]), ...plans[i].map((p) => [p.start, p.start + p.duration])];
    for (const [start, end] of spans) {
      for (let h = Math.floor((start - begin) / 3600); h <= Math.floor((end - begin - 1) / 3600); h++) if (h >= 0 && h < span) busy.add(h);
    }
  });
  if (!busy.size) for (let h = 7; h < 24; h++) busy.add(h);
  // Only long empty stretches fold (3 hours or more, or before the first and after the last busy hour),
  // so a block's height matches its real length against the hour labels.
  const first = Math.min(...busy);
  const last = Math.max(...busy);
  const shown = new Set(busy);
  for (let h = first; h <= last; h++) {
    if (busy.has(h)) continue;
    let end = h;
    while (end <= last && !busy.has(end)) end++;
    if (end - h < 3) for (let k = h; k < end; k++) shown.add(k);
    h = end - 1;
  }
  const rows = [];
  for (let h = 0; h < span; h++) {
    if (shown.has(h)) rows.push({ first: h, last: h + 1, active: true });
    else if (rows.length && !rows.at(-1).active) rows.at(-1).last = h + 1;
    else rows.push({ first: h, last: h + 1, active: false });
  }
  const band = 28;
  const activeCount = rows.filter((r) => r.active).length;
  const availableHour = Math.max(24, (height - header - band * (rows.length - activeCount)) / activeCount);
  // On a phone, Day and Week fill the screen height.
  const hourH = compact || days.length === 1 ? availableHour : Math.min(150, availableHour);
  let y = header;
  for (const row of rows) { row.top = y; y += row.active ? hourH : band; }
  const yOf = (offset) => {
    const hours = offset / 3600;
    for (const row of rows) {
      if (hours >= row.first && hours <= row.last) return row.top + (row.active ? hourH : band) * (hours - row.first) / (row.last - row.first);
    }
    return y;
  };
  box.style.height = `${y + 4}px`;
  const column = (width - gutter - 6) / days.length;
  const parts = [];
  const hourLabel = (offset) => hhmm(windows[0][0] + offset * 3600);
  rows.forEach((row, n) => {
    if (row.active) {
      parts.push(`<div class="hour-line" style="left:${gutter}px;right:6px;top:${row.top}px"></div>`,
        `<div class="time" style="left:0;width:${gutter - 10}px;top:${Math.max(header, row.top - 9)}px">${hourLabel(row.first)}</div>`);
    } else {
      // A folded stretch is a shaded strip; the hour before it is labeled where it ends.
      parts.push(`<div class="fold" style="left:${gutter}px;right:6px;top:${row.top}px;height:${band}px"></div>`);
      if (n > 0) parts.push(`<div class="time" style="left:0;width:${gutter - 10}px;top:${row.top - 9}px">${hourLabel(row.first)}</div>`);
    }
  });
  days.forEach((day, i) => {
    const x0 = gutter + i * column;
    parts.push(`<div class="col-line" style="left:${x0}px;top:${header}px;height:${y - header}px"></div>`);
    if (header) {
      const label = parseDay(day).toLocaleString("en-GB", { weekday: "short" }) + " " + day.slice(8);
      parts.push(`<div class="day-head ${day === today() ? "today" : ""}" data-day="${day}" style="left:${x0}px;width:${column}px;top:4px">${label}</div>`);
    }
    const begin = windows[i][0];
    const events = [];
    // The Week view names a block by its task alone; the tooltip keeps the subject and category.
    const label = (row) => (days.length > 1 ? row.task || sessionTitle(row) : sessionTitle(row));
    const addEvent = (start, end, minimum, render) => {
      const height = Math.min(y - header, Math.max(minimum, end - start));
      const top = Math.min(start, y - height);
      events.push({ top, bottom: top + height, height, render, realTop: start, realBottom: end });
    };
    for (const plan of plans[i]) {
      const cat = { color: rowColor(plan) };
      const top = yOf(plan.start - begin);
      const bottom = yOf(plan.start + plan.duration - begin);
      addEvent(top, bottom, 24, (left, w, top, height) =>
        parts.push(`<div class="plan-block" data-plan-edit="${esc(plan.key)}" title="Planned · ${esc(sessionTitle(plan))} · ${hhmm(plan.start)}"
        style="left:${left}px;width:${w}px;top:${top}px;height:${height}px;border-color:${esc(cat.color)};color:${esc(cat.color)}">${esc(label(plan))}</div>`));
    }
    const sessions = new Map();
    for (const block of blocks[i]) {
      const { kind, row } = block;
      if (kind === "pause") continue;
      if (kind === "break" && block.start >= row.end) {
        // Older records kept the break after the session.
        const top = yOf(block.start - begin);
        const when = `${hhmm(block.start)}–${hhmm(block.end)}`;
        const length = focusText(block.end - block.start);
        // Week shows no breaks; Day shows every break with its text, taller than real when it is short.
        if (days.length > 1) continue;
        addEvent(top, yOf(block.end - begin), 22, (left, w, top, height) =>
          parts.push(`<div class="break-block" data-edit="${esc(row.id)}" title="Break · ${when} · ${length}"
          style="left:${left}px;width:${w}px;top:${top}px;height:${height}px;background:${calmBreak(rowColor(row))};border-color:transparent;color:var(--ink)">Break ${length} · ${when}</div>`));
        continue;
      }
      if (!sessions.has(row.id)) sessions.set(row.id, { row, start: block.start, end: block.end, inner: [] });
      const entry = sessions.get(row.id);
      entry.start = Math.min(entry.start, block.start);
      // A break typed past the end of a finished block never makes the block look longer.
      const until = row.live ? block.end : Math.min(block.end, row.end);
      entry.end = Math.max(entry.end, until);
      if (kind === "break" && until > block.start) entry.inner.push({ ...block, end: until });
    }
    for (const { row, start, end, inner } of sessions.values()) {
      const cat = { color: rowColor(row) };
      const title = sessionTitle(row);
      const name = label(row);
      const span = `${hhmm(row.start)}–${row.live ? "now" : hhmm(row.end)}`;
      const detail = `${span} · ${focusText(row.actual)}`;
      // Just tall enough for one line; a block under 40 px shows its name and time side by side.
      const shownBreaks = days.length === 1 ? inner : [];
      addEvent(yOf(start - begin), yOf(end - begin), shownBreaks.length ? 44 + shownBreaks.length * 24 : 24, (left, w, displayTop, height) => {
        const labelled = shownBreaks;
        const bands = () => [];
        const stripes = partsOf(row);
        if (stripes.length) {
          for (const p of stripes) {
            const pTop = Math.max(displayTop, yOf(Math.max(p.from, begin) - begin));
            const pBottom = Math.min(displayTop + height, Math.max(yOf(Math.min(p.to, begin + 86400) - begin), pTop + 22));
            if (pBottom - pTop < 4) continue;
            const pTitle = sessionTitle({ ...p, parts: null });
            const pName = days.length > 1 ? p.task || pTitle : pTitle;
            parts.push(`<div class="block stripe ${pBottom - pTop < 40 ? "short" : ""}" data-edit="${esc(row.id)}" title="${esc(pTitle)} · ${focusText(p.work)}"
              style="left:${left}px;width:${w}px;top:${pTop}px;height:${pBottom - pTop}px;${calmBlock(rowColor(p), bands(pTop, pBottom - pTop))}">
              <div class="block-heading"><div class="t">${esc(pName)}</div></div><div class="l">${hhmm(p.from)}–${row.live && p === stripes.at(-1) ? "now" : hhmm(p.to)} · ${focusText(p.work)}</div></div>`);
          }
        } else {
          parts.push(`<div class="block ${height < 40 ? "short" : ""}" data-edit="${esc(row.id)}" title="${esc(title)} · ${detail}"
            style="left:${left}px;width:${w}px;top:${displayTop}px;height:${height}px;${calmBlock(cat.color, bands(displayTop, height))}">
            <div class="block-heading"><div class="t">${esc(name)}</div></div><div class="l">${detail}</div></div>`);
        }
        // Day: every break gets its own band with its text, at least one line tall, in time order, below the title
        // and never overlapping the next one; when short breaks are enlarged they are pushed back inside the block.
        const place = labelled.map((b) => {
          const top = Math.max(displayTop + 40, yOf(b.start - begin));
          return { b, top, bottom: Math.max(top + 22, yOf(b.end - begin)) };
        });
        for (let n = 1; n < place.length; n++) {
          if (place[n].top < place[n - 1].bottom + 2) {
            const size = place[n].bottom - place[n].top;
            place[n].top = place[n - 1].bottom + 2;
            place[n].bottom = place[n].top + size;
          }
        }
        let limit = displayTop + height - 2;
        for (let n = place.length - 1; n >= 0; n--) {
          if (place[n].bottom > limit) {
            const size = Math.min(place[n].bottom - place[n].top, Math.max(22, limit - (displayTop + 40)));
            place[n].bottom = limit;
            place[n].top = limit - size;
          }
          limit = place[n].top - 2;
        }
        for (const { b, top, bottom } of place) {
          const when = `${hhmm(b.start)}–${hhmm(b.end)}`;
          const length = focusText(b.end - b.start);
          parts.push(`<div class="break-block inner" data-edit="${esc(row.id)}" title="Break · ${when} · ${length}"
            style="left:${left + 6}px;width:${w - 12}px;top:${top}px;height:${bottom - top}px;background:${calmBreak(cat.color)};border-color:transparent;color:var(--ink)">Break ${length} · ${when}</div>`);
        }
      });
    }
    // Give overlapping display blocks separate lanes, including closely spaced short sessions.
    events.sort((a, b) => a.top - b.top || b.height - a.height);
    // When only the minimum height makes two blocks touch: the later one moves down by at most one line, and never
    // because the one before it was moved (so times never drift); otherwise the earlier one is trimmed to end where
    // the next begins. Only if neither fits do they sit side by side.
    for (let n = 1; n < events.length; n++) {
      const [before, event] = [events[n - 1], events[n]];
      if (event.realTop >= before.realBottom - 0.5 && event.top < before.bottom) {
        const shift = before.bottom - event.top;
        const room = event.top - before.top;
        if (!before.moved && shift <= 24) {
          event.top += shift;
          event.bottom += shift;
          event.moved = true;
        } else if (room >= 14) {
          before.height = room;
          before.bottom = event.top;
        }
      }
    }
    for (let first = 0; first < events.length;) {
      const lanes = [];
      let end = first;
      let groupBottom = events[first].bottom;
      do {
        const event = events[end++];
        const freeLane = lanes.findIndex((bottom) => bottom <= event.top);
        event.lane = freeLane < 0 ? lanes.length : freeLane;
        lanes[event.lane] = event.bottom;
        groupBottom = Math.max(groupBottom, event.bottom);
      } while (end < events.length && events[end].top < groupBottom);
      const laneWidth = column / lanes.length;
      for (const { lane, top, height, render } of events.slice(first, end)) {
        const inset = Math.min(3, laneWidth / 4);
        render(x0 + lane * laneWidth + inset, laneWidth - 2 * inset, top, height);
      }
      first = end;
    }
    const now = Date.now() / 1000;
    if (now >= windows[i][0] && now < windows[i][1]) {
      parts.push(`<div class="now-line" style="left:${x0}px;width:${column}px;top:${yOf(now - begin)}px"></div>`);
    }
  });
  box.innerHTML = parts.join("");
  box.ondblclick = (e) => {
    const edit = e.target.closest("[data-edit]")?.dataset.edit;
    if (edit) return openSession(edit);
    const planKey = e.target.closest("[data-plan-edit]")?.dataset.planEdit;
    if (planKey) return openPlan(planKey);
  };
  box.onclick = (e) => {
    if (e.target.closest("[data-edit], [data-plan-edit]")) return;
    const day = e.target.closest("[data-day]")?.dataset.day;
    if (day) return openDay(day);
    const rect = box.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const yy = e.clientY - rect.top;
    const index = Math.floor((x - gutter) / column);
    if (x < gutter || index < 0 || index >= days.length || yy < header) return;
    const row = rows.find((r) => yy >= r.top && yy <= r.top + (r.active ? hourH : band));
    if (!row) return;
    const offset = row.active ? (row.first + (yy - row.top) / hourH) * 3600 : row.first * 3600;
    const moment = windows[index][0] + Math.floor(offset / 900) * 900;
    editPlan(null, `${localDay(moment)} ${hhmm(moment)}`);
  };
}

// ---------- insights ----------

function hm(seconds) {
  // Insights write every time in hours and minutes, such as 0h 45m or 12h 05m.
  const minutes = Math.round(Math.max(0, seconds) / 60);
  return `${Math.floor(minutes / 60)}h ${pad(minutes % 60)}m`;
}

function insightsView(target) {
  const rows = liveSessions();
  const totals = dailyTotals(rows);
  const day = today();
  const week = weekStart(day);
  const sum = (from, to) => Object.entries(totals).filter(([d]) => d >= from && d <= to).reduce((n, [, v]) => n + v, 0);
  const card = (title, value, detail = "") => `<div class="card insight"><div class="grow"><div class="title">${title}</div>
    <div class="insight-value">${value}</div>${detail ? `<div class="muted">${detail}</div>` : ""}</div></div>`;
  if (!rows.length) {
    target.innerHTML = '<h2>Productivity insights</h2><p class="muted">No work yet. Insights appear after your first work block.</p>';
    return;
  }
  const parts = [];
  // 1. Goals, in hours.
  const thisWeek = sum(week, day);
  const lastWeekSoFar = sum(addDays(week, -7), addDays(day, -7));
  const goalWeek = settings().weekly * 60;
  const change = thisWeek - lastWeekSoFar;
  parts.push(card("This week", `${hm(thisWeek)} of ${hm(goalWeek)}`,
    `${Math.round(100 * thisWeek / goalWeek)}% of the weekly goal · ${change >= 0 ? "+" : "−"}${hm(Math.abs(change))} compared with this point last week`));
  parts.push(card("Today", `${hm(totals[day] ?? 0)} of ${hm(goalOn(settings(), day))}`));
  // 2. Daily average.
  const avg7 = sum(addDays(day, -6), day) / 7;
  const avg28 = sum(addDays(day, -27), day) / 28;
  parts.push(card("Daily average", `${hm(avg7)} a day this past week`, `${hm(avg28)} a day over the last 4 weeks`));
  // 3. Best time of day: the two hours with the most work in the last 4 weeks.
  const byHour = Array(24).fill(0);
  for (let n = 0; n < 28; n++) {
    for (const b of dayBlocks(rows, addDays(day, -n)).filter((x) => x.kind === "focus")) {
      for (let t = b.start; t < b.end;) {
        const d = new Date(t * 1000);
        const next = Math.min(b.end, new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 1).getTime() / 1000);
        byHour[d.getHours()] += next - t;
        t = next;
      }
    }
  }
  const pairs = byHour.map((v, h) => [h, v + (byHour[h + 1] ?? 0)]).slice(0, 23);
  const [bestHour, bestSeconds] = pairs.reduce((a, b) => (b[1] > a[1] ? b : a));
  if (bestSeconds > 0) parts.push(card("Your best time to work", `${pad(bestHour)}:00 to ${pad(bestHour + 2)}:00`,
    `${hm(bestSeconds)} of work fell in these two hours over the last 4 weeks`));
  // 4. Strongest weekday over the last 8 weeks.
  const byWeekday = Array(7).fill(0);
  for (let n = 1; n <= 56; n++) { const d = addDays(day, -n); byWeekday[(parseDay(d).getDay() + 6) % 7] += totals[d] ?? 0; }
  const strongest = byWeekday.indexOf(Math.max(...byWeekday));
  const names = ["Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays", "Sundays"];
  if (byWeekday[strongest] > 0) parts.push(card("Strongest day", names[strongest], `${hm(byWeekday[strongest] / 8)} on average over the last 8 weeks`));
  // 5. Subjects in the last 4 weeks, levels combined (History - HL and History - SL count as History).
  const from = addDays(day, -27);
  const bySubject = new Map();
  for (const row of rows) {
    const seconds = Object.entries(dailyTotals([row])).filter(([d]) => d >= from && d <= day).reduce((n, [, v]) => n + v, 0);
    if (!seconds) continue;
    const pieces = partsOf(row).length ? partsOf(row).map((p) => [p.subject ?? "", p.work * seconds / (row.actual || 1)]) : [[row.subject ?? "", seconds]];
    for (const [id, value] of pieces) {
      const subject = data().subjects.find((x) => x.id === id);
      const name = subject ? levelFamily(id) ?? itemLabel("subjects", id) : "No subject";
      bySubject.set(name, (bySubject.get(name) ?? 0) + value);
    }
  }
  const all = [...bySubject.values()].reduce((a, b) => a + b, 0);
  const ranked = [...bySubject].sort((a, b) => b[1] - a[1]);
  if (ranked.length) parts.push(card("Where your time went", ranked.slice(0, 3).map(([name, v]) => `${esc(name)} ${hm(v)}`).join(" · "),
    `Last 4 weeks · ${ranked.slice(0, 3).map(([name, v]) => `${esc(name)} ${Math.round(100 * v / all)}%`).join(" · ")}`));
  // 6. Work blocks this month.
  const month = day.slice(0, 7);
  const blocksThisMonth = rows.filter((r) => localDay(r.start).startsWith(month) && r.actual > 0);
  if (blocksThisMonth.length) {
    const longest = blocksThisMonth.reduce((a, b) => (b.actual > a.actual ? b : a));
    parts.push(card("Work blocks this month", `${hm(blocksThisMonth.reduce((n, r) => n + r.actual, 0) / blocksThisMonth.length)} on average`,
      `${blocksThisMonth.length} blocks · longest ${hm(longest.actual)} (${esc(sessionTitle(longest))})`));
  }
  // 7. Tasks.
  const weekStartTime = parseDay(week).getTime() / 1000;
  const doneThisWeek = data().tasks.flatMap((t) => [t, ...(t.subtasks ?? [])]).filter((t) => t.done && (t.done_at ?? 0) >= weekStartTime).length;
  const overdue = data().tasks.filter((t) => !t.done && t.due && t.due < day).length;
  parts.push(card("Tasks", `${doneThisWeek} done this week`, overdue ? `${overdue} overdue` : "Nothing overdue"));
  target.innerHTML = `<h2>Productivity insights</h2>${parts.join("")}`;
}

// ---------- data ----------

function download(name, text, type) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type }));
  link.download = name;
  link.click();
  URL.revokeObjectURL(link.href);
}

function exportCsv() {
  const names = Object.fromEntries(data().categories.map((c) => [c.id, c.name]));
  const fields = ["id", "task", "subject", "subject_id", "category", "category_id", "start", "end", "planned", "actual", "extensions",
    "break_seconds", "break_status", "pauses", "breaks", "status", "notes", "quality", "plan"];
  const cell = (value) => {
    let text = String(value ?? "");
    if (/^[=+\-@]/.test(text.trimStart())) text = `'${text}`;
    return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  const lines = data().sessions.map((r) => fields.map((f) => cell({
    ...r, subject: subjectName(r.subject), subject_id: r.subject, category: names[r.category] ?? "", category_id: r.category,
    start: new Date(r.start * 1000).toISOString(), end: new Date(r.end * 1000).toISOString(),
    pauses: JSON.stringify(r.pauses), breaks: JSON.stringify(r.breaks ?? []),
  }[f])).join(","));
  download(`pomodoro-${today()}.csv`, "﻿" + [fields.join(","), ...lines].join("\n"), "text/csv");
  setNotice("Sessions saved as a spreadsheet.");
}

// Categories and subjects are the same kind of list: name and color, renamed, recolored or deleted the same way.
const LISTS = {
  categories: { title: "Categories", one: "category", field: "category", empty: "Uncategorized" },
  subjects: { title: "Subjects", one: "subject", field: "subject", empty: "No subject" },
};

function listPanel(kind) {
  const { title, one } = LISTS[kind];
  return `<section class="list-panel" data-list="${kind}">
    <div class="row"><h2 style="margin:0">${title}</h2><span class="spacer"></span>
      <button class="btn icon" data-add title="Add ${one}" aria-label="Add ${one}">+</button></div>
    <div class="items" style="margin-top:8px">${data()[kind].map((item) => `<div class="card list-item ${item.parent ? "child" : ""}" data-item="${esc(item.id)}"
      title="Double-click to rename. Hold and drag to move; drag right to put it under the one above.">
      <input type="color" data-color="${esc(item.id)}" value="${esc(item.color)}" title="Change color" aria-label="Color of ${esc(item.name)}">
      <div class="grow"><b>${esc(item.name)}</b></div>
      <button class="btn icon" data-delete-item="${esc(item.id)}" title="Delete ${one}" aria-label="Delete ${esc(item.name)}">🗑️</button></div>`).join("")
      || `<p class="muted">No ${title.toLowerCase()} yet.</p>`}</div></section>`;
}

function syncCard() {
  const cfg = syncConfig();
  return `<div class="card sync-card"><div class="grow"><div class="title">Google Sheet sync</div>
      <div class="muted" id="sync-status">${esc(syncStatusText())}</div>
      ${cfg ? "" : `<div class="sync-fields">
        <label for="sync-url">Web address</label><input class="field" id="sync-url" autocomplete="off" spellcheck="false">
        <label for="sync-key">Key</label><input class="field" id="sync-key" type="password" autocomplete="off"></div>`}</div>
    ${cfg ? '<button class="btn" id="sync-now">Sync now</button><button class="btn" id="sync-qr">Connect a phone</button><button class="btn" id="sync-off">Disconnect</button>'
      : '<button class="btn primary" id="sync-on">Connect</button>'}
    <div class="sync-qr" id="sync-qr-box" hidden></div></div>`;
}

function dataView(target) {
  target.innerHTML = `<h2>Data</h2>${syncCard()}
    <div class="card"><div class="grow"><div class="title">Session spreadsheet</div><div class="muted">CSV file of every work session</div></div>
      <button class="btn" id="csv">Export sessions</button></div>
    <div class="card"><div class="grow"><div class="title">Backup</div><div class="muted">Sessions, schedule and settings in one file</div></div>
      <button class="btn" id="backup">Save backup</button></div>
    <div class="card"><div class="grow"><div class="title">Restore a backup</div><div class="muted">Replaces the data on this device. Desktop backups work too.</div></div>
      <button class="btn" id="restore">Choose backup</button><input type="file" id="file" accept=".json" hidden></div>
    <div class="card"><div class="grow"><div class="title">Import from Notion</div><div class="muted">Adds tasks from a Notion database CSV export</div></div>
      <button class="btn" id="import-notion">Choose CSV</button><input type="file" id="notion-file" accept=".csv" hidden></div>
`;
  target.querySelector("#sync-on")?.addEventListener("click", () => {
    const url = target.querySelector("#sync-url").value.trim();
    const key = target.querySelector("#sync-key").value.trim();
    const problems = [];
    if (!SHEET_ADDRESS.test(url)) problems.push("Web address: paste the address that ends in /exec.");
    if (key.length < 16) problems.push("Key: paste the whole key.");
    if (problems.length) return setNotice(problems.join(" "));
    localStorage.setItem(SYNC_STORE, JSON.stringify({ url, key, lastSync: 0 }));
    syncState.error = "";
    dataView(target);
    syncNow();
  });
  target.querySelector("#sync-now")?.addEventListener("click", () => syncNow());
  target.querySelector("#sync-qr")?.addEventListener("click", () => {
    // A QR code the phone's camera opens: the app with this device's sync address and key after "#".
    const box = target.querySelector("#sync-qr-box");
    if (!box.hidden) { box.hidden = true; box.innerHTML = ""; return; }
    const cfg = syncConfig();
    const link = `${location.origin}${location.pathname}#connect=${encodeURIComponent(btoa(JSON.stringify({ url: cfg.url, key: cfg.key })))}`;
    if (typeof qrcode !== "function") return setNotice("The QR code could not be made. Connect the phone with the web address and key instead.");
    const qr = qrcode(0, "M");
    qr.addData(link);
    qr.make();
    box.innerHTML = `${qr.createSvgTag({ cellSize: 5, margin: 4, scalable: true })}
      <div><b>Scan with the phone's camera</b><div class="muted">It opens the app on the phone already connected. Close this when done; anyone who sees the code can connect.</div></div>`;
    box.hidden = false;
  });
  target.querySelector("#sync-off")?.addEventListener("click", async () => {
    if (!(await askConfirm("Stop syncing on this device? The data on this device and in the Google Sheet stays.", "Disconnect"))) return;
    localStorage.removeItem(SYNC_STORE);
    setNotice("This device no longer syncs with the Google Sheet.");
    dataView(target);
  });
  const notionFile = target.querySelector("#notion-file");
  target.querySelector("#import-notion").onclick = () => notionFile.click();
  notionFile.onchange = async () => importNotion(await notionFile.files[0].text());
  target.querySelector("#csv").onclick = exportCsv;
  target.querySelector("#backup").onclick = () => {
    download(`pomodoro-backup-${today()}.json`, JSON.stringify(data(), null, 1), "application/json");
    setNotice("Backup saved.");
  };
  const file = target.querySelector("#file");
  target.querySelector("#restore").onclick = () => {
    if (timer.state.phase !== "idle") return setNotice("Finish the current work block and break before restoring a backup.");
    file.click();
  };
  file.onchange = async () => {
    try {
      const replacement = normalize(JSON.parse(await file.files[0].text()));
      if (!Array.isArray(replacement.sessions) || !Array.isArray(replacement.categories) || !Array.isArray(replacement.subjects)) {
        throw new Error("This is not an Adaptive Pomodoro backup.");
      }
      if (!(await askConfirm(`Replace the data on this device (${data().sessions.length} sessions) with this backup (${replacement.sessions.length} sessions)?`, "Replace"))) return;
      localStorage.setItem(`${KEY}-before-restore`, JSON.stringify(data()));
      timer.data = replacement;
      // A restored backup is the newest version of everything, also for the Google Sheet.
      tracking = stampAll(timer.data, Date.now() / 1000);
      timer.save();
      setNotice("Backup restored. The previous data is kept on this device as a recovery copy.");
      render();
    } catch (error) {
      setNotice(`Restore failed: ${error.message}`);
    }
  };
}

function listsView(target) {
  target.innerHTML = `<h2>Subjects & categories</h2><div class="lists">${listPanel("subjects")}${listPanel("categories")}</div>`;
  for (const panel of target.querySelectorAll("[data-list]")) {
    const kind = panel.dataset.list;
    const find = (id) => data()[kind].find((item) => item.id === id);
    panel.onclick = (e) => {
      if (e.target.closest("[data-add]")) editListItem(kind);
      const edit = e.target.closest("[data-edit-item]")?.dataset.editItem;
      if (edit) editListItem(kind, find(edit));
      const remove = e.target.closest("[data-delete-item]")?.dataset.deleteItem;
      if (remove) deleteListItem(kind, find(remove));
    };
    panel.ondblclick = (e) => {
      const id = e.target.closest("[data-item]")?.dataset.item;
      if (id && !e.target.closest("input, button")) editListItem(kind, find(id));
    };
    enableDrag(panel.querySelector(".items"), kind);
    panel.onchange = (e) => {
      const id = e.target.dataset.color;
      if (!id) return;
      find(id).color = e.target.value;
      timer.save();
      setNotice(`${find(id).name}: color changed.`);
    };
  }
}


function enableDrag(list, kind) {
  // Hold an item for a moment, then drag it. The list order is the order of the dropdowns.
  let hold = null;
  let drag = null;
  let startY = 0;
  let startX = 0;
  let wasChild = false;
  list.addEventListener("pointerdown", (e) => {
    const card = e.target.closest("[data-item]");
    if (!card || e.target.closest("input, button")) return;
    startY = e.clientY;
    startX = e.clientX;
    wasChild = card.classList.contains("child");
    hold = setTimeout(() => {
      hold = null;
      drag = card;
      card.classList.add("dragging");
      try { list.setPointerCapture(e.pointerId); } catch { /* the pointer already lifted */ }
      navigator.vibrate?.(15);
    }, 350);
  });
  list.addEventListener("pointermove", (e) => {
    if (!drag) {
      if (hold && Math.abs(e.clientY - startY) > 8) { clearTimeout(hold); hold = null; }
      return;
    }
    const after = [...list.querySelectorAll("[data-item]")].filter((c) => c !== drag)
      .find((c) => { const r = c.getBoundingClientRect(); return e.clientY < r.top + r.height / 2; });
    list.insertBefore(drag, after ?? null);
    // Dragging right tucks the item under the one above; dragging left brings it back out.
    const hasChildren = data()[kind].some((i) => i.parent === drag.dataset.item);
    const first = list.querySelector("[data-item]") === drag;
    const dx = e.clientX - startX;
    drag.classList.toggle("child", !first && !hasChildren && (dx > 30 || (wasChild && dx > -30)));
  });
  const drop = () => {
    clearTimeout(hold);
    hold = null;
    if (!drag) return;
    drag.classList.remove("dragging");
    drag = null;
    // Read the new order and groups from the list, then keep each group's items right after it.
    const items = data()[kind];
    let parent = null;
    const cards = [...list.querySelectorAll("[data-item]")];
    for (const card of cards) {
      const item = items.find((i) => i.id === card.dataset.item);
      if (card.classList.contains("child") && parent) item.parent = parent;
      else { delete item.parent; parent = item.id; }
    }
    const order = cards.map((c) => c.dataset.item);
    items.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
    timer.save();
    setNotice("Order saved.");
    showSettingsTool();
  };
  list.addEventListener("pointerup", drop);
  list.addEventListener("pointercancel", drop);
  list.addEventListener("touchmove", (e) => { if (drag) e.preventDefault(); }, { passive: false });
  list.addEventListener("contextmenu", (e) => { if (drag || hold) e.preventDefault(); });
}

function editListItem(kind, item) {
  const { one, empty } = LISTS[kind];
  formDialog(item ? `Rename ${one}` : `Add ${one}`, [["name", "Name", item?.name ?? ""]], (values) => {
    const name = values.name.trim();
    if (!name || name.length > 80) return ["Name: enter 1 to 80 characters."];
    if (name.toLowerCase() === empty.toLowerCase()) return [`Name: choose a name other than ${empty}.`];
    if (item) item.name = name;
    else data()[kind].push({ id: uid(), name, color: COLORS[data()[kind].length % COLORS.length] });
    return [];
  });
}

async function deleteListItem(kind, item) {
  const { one, field, empty } = LISTS[kind];
  const users = ["sessions", "plans"].flatMap((group) => data()[group].filter((row) => row[field] === item.id));
  const note = users.length ? ` ${users.length} sessions or planned blocks use it. They will show ${empty}.` : "";
  if (!(await askConfirm(`Delete the ${one} ${item.name}?${note}`))) return;
  users.forEach((row) => { row[field] = ""; });
  data()[kind].forEach((other) => { if (other.parent === item.id) delete other.parent; });
  data()[kind].splice(data()[kind].indexOf(item), 1);
  if (timer.focusDraft[field] === item.id) timer.setFocusDetails({ [field]: "" });
  else timer.save();
  setNotice(`${item.name} deleted.`);
  render();
}

// ---------- settings ----------

const HINTS = {
  long_after: "Work time, in hours and minutes, before the long break becomes available. Short breaks never use it up.",
  short_work: "Minutes of work that earn the short break on the right. Shorter work earns a share.",
  long_work: "Minutes of work that earn the long break on the right. Shorter work earns a share.",
  countdown: "Seconds between pressing Start and the timer beginning. 0 starts right away.",
  end_sound: "Plays when a break ends. Picking one plays it.",
  beeps: "How many times the sound repeats. Picking a number plays it.",
  beep_speed: "Time between beeps. Picking a speed plays it.",
  volume: "Release the slider to hear the selected sound. 0% is silent.",
  silent: "Mutes the break over sound. Picking a sound here still plays it.",
  notifications: "Shows a phone or Windows message when a break ends while the app is in the background, and the daily goal reminder.",
  keep_awake: "Keeps the screen on during a break, so the break over sound can play. Uses more battery.",
  warning: "Seconds before a break ends to send a warning. 0 turns it off.",
  theme: "Changes the colors right away.",
  daily: "Work time each day that keeps your streak. Hours and minutes, such as 1:30.",
  weekly: "Work time you want each week, in hours and minutes. The week starts Monday.",
  reminder: "Hour of the day to remind you if the streak goal is not reached. 18 is 6 p.m. 0 turns it off.",
};

let showSettingsTool = () => {};

function settingsView() {
  const s = settings();
  const toggle = (key, title) => row(key, title, `<input type="checkbox" class="switch" name="${key}" ${s[key] ? "checked" : ""}>`);
  const number = (key, title, value = s[key]) => row(key, title, `<input class="field small" name="${key}" value="${esc(value)}">`);
  const choice = (key, title, options) => row(key, title, `<select class="field" name="${key}">${options.map((o) =>
    `<option ${String(o) === String(s[key]) ? "selected" : ""}>${o}</option>`).join("")}</select>`);
  function row(key, title, control) {
    return `<div class="setting" title="${esc(HINTS[key] ?? "")}"><div class="what"><b>${title}</b></div><div class="control">${control}</div></div>`;
  }
  const earn = (kind, title) => `<div class="setting" title="${esc(HINTS[`${kind}_work`])}"><div class="what"><b>${title}</b></div>
    <div class="control">For every <input class="field small" name="${kind}_work" aria-label="Work minutes for ${kind} break" value="${s[`${kind}_work`]}"> min work, allow
    <input class="field small" name="${kind}_earn" aria-label="Earned ${kind} break minutes" value="${s[`${kind}_earn`]}"> min break</div></div>`;
  const sections = {
    Timer: earn("short", "Break earned") + earn("long", "Long break earned")
      + number("long_after", "Long break unlocks after", `${Math.floor(s.long_after / 60)}:${pad(s.long_after % 60)}`)
      + number("countdown", "Countdown before starting (seconds)"),
    Alerts: choice("end_sound", "Break over sound", ALERT_TONES)
      + choice("beeps", "Beeps", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) + choice("beep_speed", "Beep speed", BEEP_SPEEDS)
      + row("volume", "Sound volume", `<input type="range" name="volume" min="0" max="100" value="${s.volume}"><span id="vol">${s.volume}%</span>`)
      + toggle("silent", "Mute the break over sound") + toggle("notifications", "Notify when a break ends")
      + toggle("keep_awake", "Keep screen on during breaks") + number("warning", "Warn before a break ends (seconds)"),
    Appearance: appearanceHtml(),
    Goals: number("daily", "Daily streak goal", `${Math.floor(s.daily / 60)}:${pad(s.daily % 60)}`)
      + number("weekly", "Weekly work goal", `${Math.floor(s.weekly / 60)}:${pad(s.weekly % 60)}`) + number("reminder", "Daily goal reminder (hour)"),
  };
  const tools = { "Subjects & categories": listsView, History: historyView, Insights: insightsView, Data: dataView };
  const order = ["Timer", "Subjects & categories", "Appearance", "Alerts", "Goals", "History", "Insights", "Data"];
  main.innerHTML = `<div class="settings-heading"><h1>Settings</h1>
    <span class="settings-version">Version ${APP_VERSION}</span></div><div class="settings">
    <nav class="sections" aria-label="Settings">${order.map((n) =>
      `<button data-section="${n}">${n}</button>`).join("")}</nav>
    <form id="settings-form"><div class="errors" id="errors" style="color:#ffb4a8"></div>
      ${Object.entries(sections).map(([n, html]) => `<div data-page-section="${n}" hidden><h2>${n}</h2>${html}</div>`).join("")}
      <div class="footer-save"><button class="btn primary" type="submit">Save settings</button></div>
    </form><div id="settings-tool" hidden></div></div>`;
  const form = main.querySelector("#settings-form");
  const toolPanel = main.querySelector("#settings-tool");
  function showSection(name) {
    ui.section = name;
    main.querySelectorAll("[data-section]").forEach((b) => {
      const current = b.dataset.section === name;
      b.classList.toggle("on", current);
      b.setAttribute("aria-current", current ? "true" : "false");
    });
    main.querySelectorAll("[data-page-section]").forEach((p) => { p.hidden = p.dataset.pageSection !== name; });
    const tool = tools[name];
    form.hidden = Boolean(tool);
    form.querySelector(".footer-save").hidden = name === "Appearance";
    toolPanel.hidden = !tool;
    if (tool) tool(toolPanel);
  }
  showSettingsTool = () => showSection(ui.section);
  main.querySelector(".sections").onclick = (e) => {
    const name = e.target.closest("[data-section]")?.dataset.section;
    if (name) showSection(name);
  };
  showSection(ui.section in sections || ui.section in tools ? ui.section : "Timer");
  let lastSound = s.end_sound;
  const listen = () => {
    const volume = Number(form.volume.value);
    if (!volume) return setNotice("Volume is 0%. Raise it to hear the sound.");
    playAlert(lastSound, volume, Number(form.beeps.value), form.beep_speed.value);
  };
  form.end_sound.onchange = (e) => { lastSound = e.target.value; listen(); };
  form.beeps.onchange = listen;
  form.beep_speed.onchange = listen;
  form.volume.oninput = () => { main.querySelector("#vol").textContent = `${form.volume.value}%`; };
  form.volume.onchange = listen;
  bindAppearance(form);
  form.onsubmit = (event) => {
    event.preventDefault();
    const proposed = {};
    const problems = [];
    for (const key of ["silent", "notifications", "keep_awake"]) proposed[key] = form[key].checked;
    for (const key of ["end_sound", "beep_speed"]) proposed[key] = form[key].value;
    const whole = { countdown: [0, 3600], warning: [0, 3600], reminder: [0, 23],
      short_work: [1, 600], short_earn: [1, 600], long_work: [1, 600], long_earn: [1, 600], beeps: [1, 10], volume: [0, 100] };
    for (const [key, [low, high]] of Object.entries(whole)) {
      const value = Number(form[key].value);
      if (!Number.isInteger(value) || value < low || value > high) problems.push(`${key.replace("_", " ")}: enter a whole number from ${low} to ${high}.`);
      proposed[key] = value;
    }
    const goal = /^(\d+):(\d{2})$/.exec(form.daily.value.trim());
    proposed.daily = goal && Number(goal[2]) < 60 ? Number(goal[1]) * 60 + Number(goal[2]) : NaN;
    if (!(proposed.daily >= 1 && proposed.daily <= 1440))
      problems.push("Daily streak goal: enter hours:minutes, such as 1:30.");
    const week = /^(\d+):(\d{2})$/.exec(form.weekly.value.trim());
    proposed.weekly = week && Number(week[2]) < 60 ? Number(week[1]) * 60 + Number(week[2]) : NaN;
    if (!(proposed.weekly >= 1 && proposed.weekly <= 10080))
      problems.push("Weekly work goal: enter hours:minutes, such as 10:00.");
    proposed.reminder_chosen = true;
    const unlock = /^(\d+):(\d{2})$/.exec(form.long_after.value.trim());
    proposed.long_after = unlock && Number(unlock[2]) < 60 ? Number(unlock[1]) * 60 + Number(unlock[2]) : NaN;
    if (!(proposed.long_after >= 1 && proposed.long_after <= 1440))
      problems.push("Long break unlocks after: enter hours:minutes, such as 1:00.");
    if (problems.length) {
      main.querySelector("#errors").innerHTML = problems.map(esc).join("<br>");
      return;
    }
    // A new daily goal counts from today; earlier days keep the goal they had, so past streak days stay.
    // If today's goal is already reached, the new goal starts tomorrow, so today's streak day is kept.
    if (proposed.daily !== settings().daily) {
      const history = settings().daily_history?.length ? [...settings().daily_history] : [["0000-00-00", settings().daily]];
      const reached = (dailyTotals(liveSessions())[today()] ?? 0) >= goalOn(settings(), today());
      const from = reached ? addDays(today(), 1) : today();
      proposed.daily_history = [...history.filter(([day]) => day < from), [from, proposed.daily]];
    }
    Object.assign(settings(), proposed);
    timer.save();
    keepAwake();
    setNotice("Settings saved.");
    render();
  };
}


// ---------- appearance ----------

function appearanceHtml() {
  const current = currentLook();
  const s = settings();
  const select = (key, options) => `<select class="field" data-look="${key}">${Object.keys(options).map((o) =>
    `<option ${o === current[key] ? "selected" : ""}>${o}</option>`).join("")}</select>`;
  const color = (key, label) => `<div class="setting"><div class="what"><b>${label}</b></div>
    <div class="control"><input type="color" data-look="${key}" value="${current[key]}" aria-label="${label}"></div></div>`;
  const line = (label, control) => `<div class="setting"><div class="what"><b>${label}</b></div><div class="control">${control}</div></div>`;
  const brand = line("App name", `<input class="field brand-name" data-brand="name" value="${esc(appName())}" maxlength="60" aria-label="App name">`)
    + line("App icon", `<img class="brand-icon" src="${esc(s.app_icon || DEFAULT_ICON.mark)}" alt="Current icon" width="38" height="38">
      <button type="button" class="btn" data-brand-icon>Choose image</button>
      ${s.app_icon ? '<button type="button" class="btn" data-brand-reset>Original icon</button>' : ""}
      <input type="file" accept="image/*" data-brand-file hidden>`);
  return `${brand}<div class="look-grid">${Object.entries(THEMES).map(([name, t]) => `<button type="button" class="look-card ${name === s.theme ? "on" : ""}"
      data-template="${name}" style="background:${t.bg};color:${t.ink};font-family:${FONTS[t.font]}">${name}
      <div class="chips"><span style="background:${t.focus}"></span><span style="background:${t.break}"></span><span style="background:${t.panel}"></span></div></button>`).join("")}</div>
    ${line("Text size", select("size", SIZES))}${line("Font", select("font", FONTS))}${line("Timer digits", select("digits", DIGITS))}
    ${line("Corners", select("corners", CORNERS))}
    ${color("focus", "Work color")}${color("break", "Break color")}${color("pause", "Pause color")}${color("bg", "Background")}${color("panel", "Panels")}
    ${color("line", "Lines and buttons")}${color("ink", "Text")}${color("muted", "Secondary text")}
    <div class="row" style="margin-top:8px"><button type="button" class="btn" data-reset-look>Undo my changes to ${esc(s.theme)}</button></div>`;
}

function bindAppearance(form) {
  // Everything here applies at once; unsaved edits in other sections stay in the form.
  const section = form.querySelector('[data-page-section="Appearance"]');
  section.addEventListener("click", (e) => {
    const template = e.target.closest("[data-template]")?.dataset.template;
    if (template) {
      settings().theme = template;
      settings().look = {};
    } else if (e.target.closest("[data-reset-look]")) {
      settings().look = {};
    } else if (e.target.closest("[data-brand-icon]")) {
      section.querySelector("[data-brand-file]").click();
      return;
    } else if (e.target.closest("[data-brand-reset]")) {
      delete settings().app_icon;
      setNotice("The original icon is back.");
    } else return;
    timer.save();
    applyTheme();
    section.innerHTML = `<h2>Appearance</h2>${appearanceHtml()}`;
  });
  section.addEventListener("input", (e) => {
    if (e.target.dataset.brand === "name") {
      settings().app_name = e.target.value.trim();
      applyBrand();
    }
    const key = e.target.dataset.look;
    if (key) {
      settings().look = { ...(settings().look ?? {}), [key]: e.target.value };
      applyTheme();
    }
  });
  section.addEventListener("change", (e) => {
    const sleep = e.target.dataset.sleep;
    if (sleep) settings()[sleep] = Number(e.target.value);
    if (sleep || e.target.dataset.look) timer.save();
    if (e.target.dataset.brand === "name") {
      timer.save();
      setNotice(`The app is now called ${appName()}.`);
    }
    if (e.target.matches("[data-brand-file]") && e.target.files[0]) {
      iconFrom(e.target.files[0]).then((icon) => {
        settings().app_icon = icon;
        timer.save();
        applyBrand();
        section.innerHTML = `<h2>Appearance</h2>${appearanceHtml()}`;
        setNotice("New icon saved.");
      }, (error) => setNotice(`The icon was not changed: ${error.message}`));
    }
  });
}

function iconFrom(file) {
  // Any picture becomes a square 192-pixel icon, cropped from its centre.
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      const size = 192;
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = size;
      const side = Math.min(image.naturalWidth, image.naturalHeight);
      canvas.getContext("2d").drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, size, size);
      URL.revokeObjectURL(image.src);
      resolve(canvas.toDataURL("image/png"));
    };
    image.onerror = () => reject(new Error("that file is not a picture this browser can open."));
    image.src = URL.createObjectURL(file);
  });
}

// ---------- Google Sheet sync ----------


function syncStatusText() {
  // One line: when this device last synced, or why it could not.
  const cfg = syncConfig();
  if (!cfg) return "Not connected. Paste the web address and key from your Google Sheet set-up.";
  if (syncState.pushing) return "Syncing...";
  if (syncState.error) return `Sync failed: ${syncState.error}`;
  return cfg.lastSync ? `Last synced ${dateTimeText(cfg.lastSync)}` : "Connected. Waiting for the first sync.";
}

function paintSyncStatus() {
  const line = document.getElementById("sync-status");
  if (line) line.textContent = syncStatusText();
}

function scheduleSync() {
  if (!syncConfig()) return;
  clearTimeout(syncWaiting.timer);
  syncWaiting.timer = setTimeout(() => {
    syncWaiting.timer = null;
    if (syncWaiting.read) syncWaiting.read.abort();
    syncNow();
  }, 300);
}

async function callSheet(cfg, body, signal) {
  // Plain text keeps the browser from a pre-check that Google does not answer.
  let response;
  try {
    response = await fetch(cfg.url, { signal, method: "POST", redirect: "follow", headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ key: cfg.key, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, ...body }) });
  } catch {
    throw new Error("no internet connection, or Google did not answer. Changes are kept on this device and sent later.");
  }
  const text = await response.text();
  let reply;
  try { reply = JSON.parse(text); } catch {
    throw new Error(/<html|<!doctype/i.test(text) ? "Google is waiting for the Sheet's owner to give the script permission." : "the Sheet sent an answer the app could not read.");
  }
  if (reply.error) throw new Error(reply.error);
  return reply;
}

function withoutDeviceSettings(d) {
  // The content two copies share, written the same way whatever order their fields are in:
  // without this-device settings and without the change times, so equal data always compares equal.
  const copy = normalize(d);
  DEVICE_SETTINGS.forEach((key) => delete copy.settings[key]);
  delete copy.meta;
  const sorted = (value) => (Array.isArray(value) ? value.map(sorted)
    : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])])) : value);
  return JSON.stringify(sorted(copy));
}

async function syncNow() {
  // One request whenever possible (each takes Google about 2 seconds):
  //  - changes made here are sent at once, on top of the Sheet revision this device last saw;
  //  - otherwise the regular check asks "anything newer than my revision?" and gets the data back in the same answer.
  // The first sync on a device reads everything and drops its own copies of things the Sheet already has.
  const cfg = syncConfig();
  if (!cfg) return;
  if (syncState.busy) { syncState.again = true; return; }
  clearTimeout(syncWaiting.poll);
  clearTimeout(syncWaiting.timer);
  syncWaiting.timer = null;
  syncState.busy = true;
  const started = performance.now();
  const failedBefore = Boolean(syncState.error);
  try {
    let known = cfg.lastSync && Number.isFinite(cfg.rev) ? cfg.rev : null;
    for (let attempt = 0; attempt < 4; attempt++) {
      if (known === null) {
        const pulled = await callSheet(cfg, { action: "pull" });
        if (!cfg.lastSync && pulled.data) {
          const { removed } = dedupeFirstSync(timer.data, pulled.data);
          if (removed) setNotice(`${removed} item${removed === 1 ? " was" : "s were"} already in the Google Sheet and appear only once.`);
        }
        takeRemote(pulled.data, cfg);
        known = pulled.rev;
        if (pulled.data && !syncState.dirty) break;
        syncState.dirty = true;
        continue;
      }
      if (syncState.dirty) {
        syncState.pushing = true;
        paintSyncStatus();
        const savesAtSend = saves;
        const pushed = await callSheet(cfg, { action: "push", base: known, data: timer.data });
        if (pushed.conflict) {
          // Another device got there first: merge its copy, then send the result.
          takeRemote(pushed.data, cfg);
          known = pushed.rev;
          continue;
        }
        known = pushed.rev;
        if (saves === savesAtSend) syncState.dirty = false;
        break;
      }
      // A local edit can interrupt this read. Uploads and the first pull always finish.
      syncWaiting.read = new AbortController();
      const reply = await callSheet(cfg, { action: "since", rev: known }, syncWaiting.read.signal);
      syncWaiting.read = null;
      if (reply.data) takeRemote(reply.data, cfg);
      known = reply.rev;
      if (!syncState.dirty) break;
    }
    if (syncState.dirty && known !== null) syncState.again = true;
    syncState.error = "";
    localStorage.setItem(SYNC_STORE, JSON.stringify({ ...syncConfig(), lastSync: Date.now() / 1000, rev: known, dirty: syncState.dirty }));
  } catch (error) {
    if (syncWaiting.read?.signal.aborted) return;
    syncState.error = error.message;
    if (!failedBefore) setNotice(`Google Sheet sync failed: ${error.message}`);
  } finally {
    syncWaiting.read = null;
    syncState.busy = false;
    syncState.pushing = false;
    paintSyncStatus();
    if (syncState.again) { syncState.again = false; setTimeout(syncNow, 0); }
    // Space checks from their start so a slow request adds no extra wait.
    else if (document.visibilityState === "visible" && syncConfig() && !syncState.error) {
      clearTimeout(syncWaiting.poll);
      syncWaiting.poll = setTimeout(syncNow, Math.max(0, 1500 - (performance.now() - started)));
    }
  }
}

function takeRemote(remote, cfg) {
  // Merge the Sheet's copy into this device's; anything this device has that the Sheet lacks still needs sending.
  if (!remote) { syncState.dirty = true; return; }
  const { merged, replaced } = merge(timer.data, remote, cfg.lastSync ?? 0);
  applyMerged(merged);
  if (replaced.length) showReplaced(replaced);
  if (withoutDeviceSettings(timer.data) !== withoutDeviceSettings(remote)) syncState.dirty = true;
}

function applyMerged(merged) {
  // Changes from other devices replace this device's copy; the screen updates when nothing is being typed.
  const next = normalize(merged);
  if (JSON.stringify(next) === JSON.stringify(timer.data)) return;
  timer.data = next;
  tracking = startTracking(timer.data);
  localStorage.setItem(KEY, JSON.stringify(timer.data));
  if (dialog.open || document.activeElement?.matches("input, textarea, select")) ui.syncDirty = true;
  else render();
}

function showReplaced(replaced) {
  // A change made here that lost to a later change on another device: say so, and offer to keep it.
  syncState.replaced = replaced;
  const label = ({ kind, mine }) => mine?.name ?? mine?.task ?? { settings: "Settings", state: "The timer", order: "The order of subjects and categories",
    rests: "Rest days" }[kind] ?? "An item";
  let bar = document.getElementById("sync-banner");
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "sync-banner";
    bar.setAttribute("role", "status");
    document.body.append(bar);
  }
  const names = [...new Set(replaced.map(label))];
  bar.innerHTML = `<span>Replaced by a later change on another device: ${esc(names.slice(0, 3).join(", "))}${names.length > 3 ? ` and ${names.length - 3} more` : ""}</span>
    <button class="btn small" data-keep-mine>Keep mine</button><button class="btn small" data-dismiss>Dismiss</button>`;
  bar.onclick = (e) => {
    if (e.target.closest("[data-keep-mine]")) {
      restoreMine(timer.data, syncState.replaced, Date.now() / 1000);
      timer.save();
      setNotice("Your version is back.");
      render();
    }
    if (e.target.closest("[data-keep-mine], [data-dismiss]")) bar.remove();
  };
}

// ---------- loop ----------

function pulse() {
  if (ui.syncDirty && !dialog.open && !document.activeElement?.matches("input, textarea, select")) { ui.syncDirty = false; render(); }
  const before = data().sessions.length;
  timer.tick();
  if (ui.page === "Timer") {
    if (data().sessions.length !== before) timerView();
    else paintTimer();
  }
  const working = ["running", "paused", "break"].includes(timer.state.phase);
  const minute = Math.floor(Date.now() / 60000);
  if (working && ui.page === "Timer" && Date.now() - (ui.streakAt ?? 0) > 10000) {
    ui.streakAt = Date.now();
    const box = document.getElementById("streak");
    if (box) box.innerHTML = streakHtml();
  }
  if (working && ui.page === "Calendar" && !dialog.open && ui.calendarMinute !== minute) {
    if (ui.calendarMinute !== undefined) render();
    ui.calendarMinute = minute;
  }
  const s = settings();
  const hour = new Date().getHours();
  if (s.reminder && hour === s.reminder && data().reminder_day !== today()) {
    data().reminder_day = today();
    timer.save();
    if ((dailyTotals(data().sessions)[today()] ?? 0) < s.daily * 60) notify("Your streak goal for today is not reached yet.", s);
  }
}

document.addEventListener("keydown", (e) => {
  if (e.ctrlKey && e.code === "Space") {
    e.preventDefault();
    const first = timer.actions()[0];
    if (PRIMARY.includes(first)) command(first);
  }
});
window.addEventListener("storage", (e) => {
  // Another tab changed the data: load it so two tabs never overwrite each other.
  if (e.key === KEY) { timer.data = normalize(store.load()); tracking = startTracking(timer.data); render(); }
});

// The phone app: installing the site adds it to the home screen; this keeps its files for use without internet.
if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});

render();
keepAwake();
setInterval(pulse, 250);
syncNow();
// While the app is on screen it keeps checking the Sheet (see syncNow); this is a backstop after an error.
setInterval(() => { if (document.visibilityState === "visible") syncNow(); }, 15000);
window.addEventListener("focus", () => syncNow());
window.pomodoro = { timer, ui, render, navigate, openDay, importNotion, syncState };
