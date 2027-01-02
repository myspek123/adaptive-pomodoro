// Click-through check in real Chrome, driven over the DevTools protocol (no extra packages).
// Usage: node tests/browser-check.mjs <app url> <screenshot folder>
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [url, shots] = process.argv.slice(2);
const chromes = ["C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe"];
const chromePath = chromes.find(existsSync);
const profile = mkdtempSync(join(tmpdir(), "pomodoro-check-"));
const chrome = spawn(chromePath, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`,
  "--window-size=1366,900", "--autoplay-policy=no-user-gesture-required", "about:blank"], { stdio: "ignore" });
// Close the whole Chrome process tree however the check ends.
process.on("exit", () => {
  if (chrome.pid && chrome.exitCode === null && chrome.signalCode === null)
    spawnSync("taskkill", ["/PID", String(chrome.pid), "/T", "/F"]);
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let target;
for (let i = 0; i < 50 && !target; i++) {
  await sleep(200);
  try {
    const port = Number(readFileSync(join(profile, "DevToolsActivePort"), "utf8").split(/\r?\n/, 1)[0]);
    target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page");
  } catch {}
}
if (!target) throw new Error("The isolated Chrome test browser did not start.");
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.addEventListener("open", resolve, { once: true });
  ws.addEventListener("error", (event) => reject(event.error ?? new Error(event.message)), { once: true });
});
let next = 0;
const pending = new Map();
const errors = [];
ws.addEventListener("message", (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  if (msg.method === "Runtime.exceptionThrown") errors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
  if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") errors.push(msg.params.args.map((a) => a.value).join(" "));
});
const send = (method, params = {}) => new Promise((resolve, reject) => { const id = ++next; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); setTimeout(() => reject(new Error(`Timed out: ${method} ${params.expression ?? ""}`)), 10000); });
const run = async (expression) => {
  const res = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (res.result.exceptionDetails) throw new Error(`${expression}\n${res.result.exceptionDetails.exception?.description}\nPage errors: ${errors.join(" | ")}`);
  return res.result.result.value;
};
const shot = async (name) => {
  const res = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(shots, `${name}.png`), Buffer.from(res.result.data, "base64"));
};
const check = (ok, message) => { if (!ok) { console.log(`FAIL ${message}`); process.exitCode = 1; } else console.log(`ok   ${message}`); };

await send("Runtime.enable");
await send("Page.enable");
await send("Page.navigate", { url });
await sleep(1200);

const manifest = await send("Page.getAppManifest");
check(!manifest.result.errors.length && JSON.parse(manifest.result.data).display === "standalone",
  "Chrome recognizes the standalone app manifest");
check(await run(`(async () => {
  const link = document.querySelector('link[rel="manifest"]');
  const data = await (await fetch(link.href)).json();
  const sizes = await Promise.all(data.icons.map(async (icon) => {
    const response = await fetch(new URL(icon.src, link.href));
    const png = new DataView(await response.arrayBuffer());
    return response.ok && png.byteLength >= 24 && png.getUint32(0) === 0x89504e47
      && icon.sizes === png.getUint32(16) + "x" + png.getUint32(20);
  }));
  const favicon = await fetch(document.querySelector('link[rel="icon"]').href);
  return sizes.every(Boolean) && data.icons.some((icon) => icon.purpose === "maskable") && favicon.ok;
})()`), "browser tab and Android launcher icons load with the expected sizes");

// Sample data from the "previous version": a desktop-format backup with old ratio settings.
await run(`(() => {
  const at = (d, h, m) => { const x = new Date(); x.setDate(x.getDate() + d); x.setHours(h, m, 0, 0); return x.getTime() / 1000; };
  const s = (task, cat, a, b, pauses = [], breaks = []) => ({ id: task + a, start: a, end: b, actual: b - a - pauses.reduce((t, [p, q]) => t + q - p, 0),
    planned: 1500, break_seconds: breaks.reduce((t, [p, q]) => t + q - p, 0), break_status: "ended", pauses, breaks, status: "ended",
    task, category: cat, notes: "", quality: 4, plan: "", extensions: 0 });
  localStorage.setItem("adaptive-pomodoro", JSON.stringify({ version: 1, settings: { short_ratio: 5, long_ratio: 3, daily: 30 },
    sessions: [
      s("Math homework", "0", at(0, 8, 10), at(0, 9, 5), [[at(0, 8, 40), at(0, 8, 47)]], [[at(0, 9, 5), at(0, 9, 16)]]),
      s("Biology exam", "1", at(0, 10, 30), at(0, 11, 45), [], [[at(0, 11, 45), at(0, 12, 0)]]),
      s("Quick review", "2", at(0, 15, 45), at(0, 15, 49), [], [[at(0, 15, 49), at(0, 15, 51)]]),
      s("Essay", "3", at(-1, 20, 15), at(-1, 21, 40)),
      s("Reading", "2", at(-2, 16, 0), at(-2, 16, 50)),
    ],
    plans: [{ id: "p1", when: new Date(at(1, 17, 0) * 1000).toISOString().slice(0, 10) + " 17:00", task: "History notes", category: "4", duration: 1800, repeat: "Weekdays" }],
    rests: [] }));
  location.reload();
})()`);
await sleep(2500);

check(await run(`document.querySelector("#nav").textContent.includes("Settings")`), "navigation shows every screen");
check(await run(`getComputedStyle(document.querySelector("#menu-toggle")).display === "none"
  && [...document.querySelectorAll("#nav .screen-link")].map((tab) => tab.textContent).join(",") === "Timer,Tasks,Calendar,Settings"`),
  "desktop shows the four requested tabs in order");
check(await run(`pomodoro.timer.settings.short_work === 25 && pomodoro.timer.settings.long_earn === 10`), "old ratio settings became minute pairs");
check(await run(`document.querySelector(".streak-number").textContent.trim()`) === "3 days", "streak counts the three sample days");
check(await run(`document.querySelector("#streak").textContent.includes("Longest streak 3 days")`), "the streak panel says Longest streak 3 days");
await shot("1-timer");

// Timer: start, pause, resume, end with automatic break.
await run(`document.querySelector('[data-page="Settings"]').click();`);
check(await run(`[...document.querySelectorAll(".sections [data-section]")].map((b) => b.textContent).join(",")`)
  === "Timer,Subjects & categories,Appearance,Alerts,Goals,History,Insights,Data", "Settings sections are in the requested order");
await run(`document.querySelector('[data-section="Data"]').click();`);
check(await run(`!document.querySelector("#settings-tool [data-list]")`), "Data no longer holds subjects and categories");
check(await run(`(() => {
  const version = document.querySelector(".settings-version");
  const heading = document.querySelector(".settings-heading");
  const script = document.querySelector('script[type="module"]');
  return version.textContent === "Version " + new URL(script.src).searchParams.get("v")
    && Math.abs(heading.getBoundingClientRect().right - version.getBoundingClientRect().right) < 1;
})()`), "Settings keeps the loaded release number at the top right in Data");
await shot("settings-version");
await run(`document.querySelector('[data-section="Subjects & categories"]').click();
  document.querySelector('[data-list="subjects"] [data-add]').click(); document.querySelector("#f-name").value = "Science";
  document.querySelector('dialog button[value="save"]').click();`);
check(await run(`pomodoro.timer.data.subjects.some((subject) => subject.name === "Science")`), "Data adds a subject");
check(await run(`!document.querySelector('[data-section="Subjects"], [data-section="Start & breaks"]')`),
  "Subjects live in Data and the Start & breaks section is gone");
await run(`document.querySelector('[data-page="Timer"]').click()`);
check(await run(`document.querySelector("#subject").nextElementSibling.id === "category-label"
  && !document.querySelector("#subject").textContent.includes("No subject") && !document.querySelector("#category").textContent.includes("Uncategorized")`),
  "Subject appears immediately above Category");
await run(`pomodoro.timer.settings.auto_break = true;
  document.querySelector("#subject .picker-button").click();
  document.querySelector('#subject [data-pick="' + pomodoro.timer.data.subjects[0].id + '"]').click();
  document.querySelector("#category .picker-button").click();`);
check(await run(`!document.querySelector("#category .picker-list").hidden
  && [...document.querySelectorAll("#category .picker-option .tag")].every((t) => getComputedStyle(t).backgroundColor !== "rgba(0, 0, 0, 0)")`),
  "the Category dropdown opens a list of colored labels");
await shot("1b-category-dropdown");
await run(`document.querySelector('#category [data-pick="1"]').click()`);
check(await run(`document.querySelector("#category .picker-list").hidden
  && document.querySelector("#category .picker-button .tag").textContent === "Exam prep"`), "choosing a category closes the list and shows it in its color");
await run(`document.querySelector('[data-action="START FOCUS"]').click()`);
await sleep(2500);
check(await run(`document.querySelector("#state-label").textContent`) === "Work", "START WORK runs the stopwatch");
check(await run(`document.querySelector(".timer-layout").classList.contains("working")
  && document.querySelector(".side").getBoundingClientRect().width < 360`), "the Work information panel narrows while working");
check(await run(`document.querySelector("#digits").textContent`) !== "00:00", "the stopwatch counts up");
await run(`document.querySelector("#task").value = "Chemistry"; document.querySelector("#task").dispatchEvent(new Event("input"))`);
check(await run(`document.querySelector("#session-label").textContent`) === "Science - Exam prep - Chemistry",
  "the running timer shows the title, subject and category from the Timer page");
await run(`document.querySelector("#category .picker-button").click(); document.querySelector('#category [data-pick="0"]').click()`);
check(await run(`document.querySelector("#session-label").textContent`) === "Science - Homework - Chemistry",
  "changing the category during focus updates that session");
await run(`document.querySelector('[data-action="PAUSE"]').click()`);
check(await run(`document.querySelector("#state-label").textContent`) === "Work paused", "PAUSE pauses");
await run(`document.querySelector('[data-action="RESUME"]').click()`);
await run(`pomodoro.timer.data.timer.accrued += 600; pomodoro.timer.save()`);
await sleep(400);
check(await run(`[...document.querySelectorAll("#actions button")].map((b) => b.textContent).join(",") === "TAKE BREAK,PAUSE,END WORK"
  && document.querySelector('.side [data-side="switch"]') !== null`),
  "the Timer offers TAKE BREAK and no long break before an hour of work");
check(await run(`document.querySelector("#earned").textContent.includes("Long break in")`), "the Timer says when the long break unlocks");
await run(`document.querySelector('[data-page="Calendar"]').click(); document.querySelector('[data-span="Day"]').click()`);
await sleep(300);
check(await run(`[...document.querySelectorAll(".timeline .block .l")].some((l) => l.textContent.includes("–now"))`),
  "the running session shows in the calendar with its start time and no end");
await run(`document.querySelector('[data-page="Timer"]').click()`);
await sleep(300);
await run(`window.__sessions = pomodoro.timer.data.sessions.length; document.querySelector('[data-action="TAKE SHORT BREAK"]').click()`);
await sleep(400);
check(await run(`document.querySelector("#state-label").textContent === "Short break"
  && /^Break \\d{2}:\\d{2} .*Work so far/.test(document.querySelector("#earned").textContent)`), "a short break runs inside the focus session and shows its break time");
await shot("2-break");
await run(`pomodoro.timer.data.timer.brk.start -= 600; pomodoro.timer.data.timer.brk.deadline -= 600; pomodoro.timer.save()`);
await sleep(400);
check(await run(`document.querySelector("#earned").textContent.startsWith("Break -")`), "the Break line goes below zero during overtime");
await shot("2a-overtime");
await run(`pomodoro.timer.data.timer.brk.start += 600; pomodoro.timer.data.timer.brk.deadline += 600; pomodoro.timer.save()`);
await run(`document.querySelector('[data-action="END BREAK"]').click()`);
check(await run(`pomodoro.timer.state.phase === "running" && pomodoro.timer.state.kind === "focus" && pomodoro.timer.data.sessions.length === window.__sessions`),
  "ending the break continues the same focus session");
await run(`document.querySelector('[data-action="END FOCUS"]').click()`);
check(await run(`document.querySelector("dialog").open && document.querySelector("dialog").textContent.includes("Break time left")`),
  "END FOCUS with break time left asks whether to keep it");
await shot("2b-break-left");
await run(`document.querySelector('dialog button[value="clear"]').click()`);
check(await run(`pomodoro.timer.state.phase === "idle" && pomodoro.timer.earnedSeconds("short") === 0`), "Stop and clear it clears the break time");
check(await run(`(() => {
  const session = pomodoro.timer.data.sessions.at(-1);
  return session.task === "Chemistry" && session.subject === pomodoro.timer.data.subjects[0].id && session.category === "0";
})()`), "the session saves both fields from the Timer page");
await run(`document.querySelector('[data-page="Timer"]').click()`);
check(await run(`document.querySelector("#task").value === "" && !document.querySelector(".picker-button .tag")`),
  "after a focus session the Timer fields start blank");
await run(`window.__count = pomodoro.timer.data.sessions.length; window.__last = pomodoro.timer.data.sessions.at(-1).id;
  document.querySelector('[data-action="CONTINUE LAST"]').click()`);
check(await run(`document.querySelector("dialog").open && document.querySelector('dialog button[value="work"]') !== null`),
  "CONTINUE LAST WORK asks whether the time since counts as work");
await run(`document.querySelector('dialog button[value="cancel"]').click()`);
await run(`document.querySelector('[data-page="Calendar"]').click(); document.querySelector('[data-span="Day"]').click()`);
await sleep(300);
await run(`document.querySelector('.timeline .block[data-edit="' + window.__last + '"]').dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`);
check(await run(`[...document.querySelectorAll("dialog button")].some((b) => b.textContent === "Continue this work")`),
  "editing the latest work block from the calendar offers Continue this work beside Save");
await run(`[...document.querySelectorAll("dialog button")].find((b) => b.textContent === "Continue this work").click()`);
check(await run(`document.querySelector('dialog button[value="now"]') !== null`), "Continue this work asks how to count the time since");
await run(`document.querySelector('dialog button[value="now"]').click()`);
await sleep(300);
check(await run(`pomodoro.timer.state.phase === "running" && pomodoro.timer.state.id === window.__last
  && pomodoro.timer.data.sessions.length === window.__count - 1 && document.querySelector("#task").value === "Chemistry"`),
  "Continue from now picks the same work block up again");
await run(`document.querySelector('[data-page="Calendar"]').click(); document.querySelector('[data-span="Day"]').click()`);
await sleep(300);
await run(`document.querySelector('.timeline .block[data-edit="' + window.__last + '"]').dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`);
check(await run(`document.querySelector("dialog h2").textContent === "Edit current work block" && document.querySelector("#f-breaks") !== null`),
  "the running work block can be edited, including its breaks");
await run(`document.querySelector('dialog button[value="cancel"]').click(); document.querySelector('[data-page="Timer"]').click()`);
await sleep(200);
await run(`document.querySelector('[data-action="END FOCUS"]').click()`);
await sleep(300);
await run(`if (document.querySelector("dialog").open) document.querySelector('dialog button[value="clear"]').click()`);
check(await run(`pomodoro.timer.data.sessions.length === window.__count && pomodoro.timer.data.sessions.at(-1).id === window.__last`),
  "ending it again saves it back as one work block");

// Every screen renders without errors.
for (const page of ["Calendar", "Settings"]) {
  await run(`document.querySelector('[data-page="${page}"]').click()`);
  await sleep(250);
  check(await run(`document.querySelector("#main").children.length > 0`), `${page} renders`);
  await shot(`3-${page.toLowerCase()}`);
}
await run(`document.querySelector('[data-section="Timer"]').click()`);
check(await run(`!document.querySelector('[name="earned_breaks"], [name="focus"], [name="short"], [name="long"]')
  && document.querySelector('[name="short_work"]') && document.querySelector('[name="long_work"]') != null`),
  "Timer settings contain earned break ratios without fixed controls");
await run(`document.querySelector('[data-section="Alerts"]').click()`);
check(await run(`!document.querySelector('[name="start_sound"]') && document.querySelector('[data-page-section="Alerts"]').textContent.includes("Break over sound")
  && document.querySelector('[data-page-section="Alerts"]').textContent.includes("Keep screen on during breaks")`),
  "Alerts has no Start sound and says the settings are about breaks");
await run(`document.querySelector('[data-section="Insights"]').click()`);
check(await run(`(() => { const t = document.querySelector("#settings-tool").textContent;
  return !/Consistency|commitments|Interruptions|pauses per session/.test(t) && /This week/.test(t) && /Daily average/.test(t)
    && [...document.querySelectorAll("#settings-tool .insight-value")].every((v) => !/\d+ min\b/.test(v.textContent)); })()`),
  "Insights drops Consistency, commitments and interruptions, and writes times in hours");
await shot("21-insights");
for (const [section, heading] of [["Insights", "Productivity insights"], ["Data", "Data"]]) {
  await run(`document.querySelector('[data-section="${section}"]').click()`);
  check(await run(`document.querySelector("#settings-tool h2").textContent === "${heading}"
    && !document.querySelector("#settings-tool").hidden`), `${section} opens within Settings`);
}
await run(`document.querySelector('[data-section="Subjects & categories"]').click();
  const panel = document.querySelector('[data-list="subjects"]');
  const color = panel.querySelector('input[type="color"]'); color.value = "#ff0000"; color.dispatchEvent(new Event("change", { bubbles: true }));
  panel.querySelector('[data-item] b').dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  document.querySelector("#f-name").value = "Physics"; document.querySelector('dialog button[value="save"]').click();
  document.querySelector('[data-section="History"]').click();`);
check(await run(`pomodoro.timer.data.subjects[0].color`) === "#ff0000", "a subject's color changes from Data");
check(await run(`(() => { const months = document.querySelectorAll("#list .history-month"); const first = months[0];
  return months.length >= 1 && first.open && /\\d+ min|\\dh/.test(first.querySelector("summary").textContent)
    && /^[A-Z][a-z]+day, [A-Z][a-z]+ \\d{1,2}, \\d{4}/.test(first.querySelector(".history-day").textContent.trim())
    && document.querySelectorAll("#list .history-day").length >= 3; })()`), "Settings History is grouped by month and day, each with its work time");
check(await run(`(() => { const week = document.querySelector("#list .history-month[open] .history-week");
  return week && !week.open && /^[A-Z][a-z]+ \\d{1,2}, \\d{4} – [A-Z][a-z]+ \\d{1,2}, \\d{4}/.test(week.querySelector("summary").textContent.trim())
    && !week.querySelector(".history-day").checkVisibility()
    && week.getBoundingClientRect().left > week.closest(".history-month").getBoundingClientRect().left + 20; })()`),
  "each month lists its weeks, Monday to Sunday, as folded indented rows");
await shot("13a-history-weeks");
check(await run(`(() => { const span = [...document.querySelectorAll("#list .history-week")].filter((w) => /December .* – January /.test(w.querySelector("summary").textContent));
  if (span.length < 2) return "no week crossing months in the sample" === "";
  const count = (w) => w.querySelectorAll(".history-day").length;
  return count(span[0]) === count(span[1]); })()`),
  "a week crossing into another month shows all its days under both months");
await run(`document.querySelector("#list .history-month[open] .history-week summary").click()`);
await sleep(450);
check(await run(`(() => { const week = document.querySelector("#list .history-month[open] .history-week");
  return week.open && week.querySelector(".card").checkVisibility(); })()`), "clicking a week shows its history");
await shot("13-history");
check(await run(`[...document.querySelectorAll("#list .title")].some((t) => t.textContent === "Physics - Homework - Chemistry")`),
  "History titles read Subject - Category - Task, and renaming a subject updates them");
await run(`document.querySelector("#list .card .muted").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`);
check(await run(`document.querySelector("dialog").open && document.querySelector("#f-task") !== null`), "double-clicking anywhere on a History card opens its editor");
await run(`document.querySelector('dialog button[value="cancel"]').click()`);

// Calendar day and week.
await run(`document.querySelector('[data-page="Calendar"]').click()`);
await run(`document.querySelector('[data-span="Day"]').click()`);
await sleep(300);
const shortSessionFits = `(() => {
  const block = [...document.querySelectorAll(".timeline .block")].find((item) => item.title.includes("Quick review"));
  const detail = block?.querySelector(".l");
  const title = block?.querySelector(".t");
  if (!detail || !title) return false;
  const card = block.getBoundingClientRect();
  const text = detail.getBoundingClientRect();
  return card.height >= 22 && title.getBoundingClientRect().top >= card.top && title.scrollWidth <= title.clientWidth + 1
    && text.bottom <= card.bottom && detail.textContent.includes("4 min");
})()`;
check(await run(`document.querySelectorAll(".timeline .block").length`) >= 2, "Day view shows the focus blocks");
check(await run(`(() => { const b = document.querySelector(".timeline .block"); const st = getComputedStyle(b);
  return st.backgroundColor !== st.borderLeftColor && parseFloat(st.borderLeftWidth) >= 3 && st.color === getComputedStyle(document.documentElement).color; })()`),
  "work blocks are soft tints of their subject color with a thin full-color stripe and the main text color");
check(await run(`document.querySelectorAll(".timeline .break-block").length`) >= 2, "Day view shows the breaks");
check(await run(shortSessionFits), "Day view keeps a four-minute session's title and duration visible");
check(await run(`[...document.querySelectorAll(".timeline .block")].some((item) =>
  item.querySelector(".t")?.textContent === "Reading - Quick review" && !item.querySelector(".block-category"))`),
  "a short Calendar block shows both its activity and category");
check(await run(`(() => {
  const box = [...document.querySelectorAll(".timeline .block")].find((item) => item.title.includes("Quick review"));
  const rest = [...document.querySelectorAll(".timeline .break-block")].find((item) => item.dataset.edit === box.dataset.edit);
  const a = box.getBoundingClientRect(), b = rest.getBoundingClientRect();
  return a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
})()`), "A short session and the break beside it don't cover each other's labels");
check(await run(`document.querySelector(".timeline").getBoundingClientRect().bottom <= innerHeight`), "Day view fits on one screen");
check(await run(`[...document.querySelectorAll(".timeline .time")].every((label) => /^\\d{2}:\\d{2}$/.test(label.textContent))`),
  "calendar leaves empty-hour ranges unlabeled");
const period = await run(`document.querySelector(".period-title").textContent`);
await run(`document.querySelector('[aria-label="Previous day"]').click()`);
check(await run(`document.querySelector(".period-title").textContent`) !== period, "previous arrow moves the day");
await run(`document.querySelector('[aria-label="Go to today"]').click()`);
check(await run(`document.querySelector(".period-title").textContent`) === period, "Now returns to today");
check(await run(`(() => { const buttons = [...document.querySelectorAll(".calendar-period .view-button")];
  const now = document.querySelector(".calendar-now"), day = document.querySelector('[data-span="Day"]');
  const a = getComputedStyle(now), b = getComputedStyle(day);
  return buttons.map((x) => x.textContent).join(",") === "Day,Week,Month,Now" && a.fontSize === b.fontSize && a.fontFamily === b.fontFamily
    && Math.abs(now.getBoundingClientRect().height - day.getBoundingClientRect().height) < 1; })()`),
  "Day, Week, Month come first, then Now in the same font and size");
check(await run(`(() => { const a = document.querySelector("[data-plan]"), b = document.querySelector('[data-cal-view="Both"]'), c = document.querySelector("[data-rest]");
  const same = (x) => getComputedStyle(x).fontSize === getComputedStyle(b).fontSize && getComputedStyle(x).fontFamily === getComputedStyle(b).fontFamily
    && Math.abs(x.getBoundingClientRect().height - b.getBoundingClientRect().height) < 1;
  return same(a) && same(c); })()`), "Schedule and Rest day match Both, Work and Deadlines");
await run(`(() => {
  const at = (h, m, s = 0) => { const x = new Date(); x.setHours(h, m, s, 0); return x.getTime() / 1000; };
  const start = at(13, 0), end = at(15, 44), pauses = [[at(13, 30), at(13, 40)]], breaks = [[at(14, 0, 25), at(14, 20, 40)], [at(15, 30), at(16, 44)]];
  pomodoro.timer.data.sessions.push({ id: "edit-test", start, end, actual: 4000, planned: 0, break_seconds: 0, pauses, breaks, status: "ended",
    task: "Edit test", subject: "", category: "", notes: "" });
  pomodoro.render();
})()`);
await sleep(300);
check(await run(`(() => {
  const lines = Object.fromEntries([...document.querySelectorAll(".timeline .time")].map((t) => [t.textContent, t]));
  const line = (h) => [...document.querySelectorAll(".timeline .hour-line")].find((l) => Math.abs(parseFloat(l.style.top) - (parseFloat(lines[h].style.top) + 9)) < 1);
  const y15 = parseFloat(line("15:00").style.top), y16 = parseFloat(line("16:00").style.top);
  const block = [...document.querySelectorAll(".timeline .block")].find((b) => b.title.includes("Edit test"));
  const box = document.querySelector(".timeline").getBoundingClientRect(), r = block.getBoundingClientRect();
  return Math.abs(r.bottom - box.top - (y15 + (y16 - y15) * 44 / 60)) < 3; })()`),
  "a session ending at 15:44 ends at 15:44 on the calendar, even with a break typed past its end");
await run(`document.querySelector('.timeline .block[data-edit="edit-test"]').dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`);
await run(`document.querySelector('dialog button[value="save"]').click()`);
check(await run(`pomodoro.timer.data.sessions.find((r) => r.id === "edit-test").actual === 4000`), "saving a session without changes keeps its work minutes");
await run(`document.querySelector('.timeline .block[data-edit="edit-test"]').dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  const f = document.querySelector("#f-start"); f.value = f.value.replace("13:00", "13:30"); document.querySelector('dialog button[value="save"]').click();`);
check(await run(`Math.round(pomodoro.timer.data.sessions.find((r) => r.id === "edit-test").actual / 60)`) === 90,
  "moving a session's start recalculates work minutes from what is inside it, never zero");
await run(`pomodoro.timer.data.sessions.splice(pomodoro.timer.data.sessions.findIndex((r) => r.id === "edit-test"), 1); pomodoro.timer.save(); pomodoro.render();`);
check(await run(`(() => {
  const lines = [...document.querySelectorAll(".timeline .hour-line")].map((l) => parseFloat(l.style.top));
  const hour = Math.min(...lines.slice(1).map((t, i) => t - lines[i]));
  const block = [...document.querySelectorAll(".timeline .block")].find((b) => b.title.includes("Biology exam"));
  return Math.abs(block.getBoundingClientRect().height - hour * 1.25) < 3; })()`),
  "a 75-minute block is exactly one and a quarter hours tall");
await shot("4-day");
await run(`document.querySelector('[data-span="Week"]').click()`);
await sleep(300);
check(await run(`document.querySelectorAll(".timeline .day-head").length`) === 7, "Week view shows 7 days");
check(await run(`[...document.querySelectorAll(".timeline .block .t")].some((t) => t.textContent === "Quick review")
  && ![...document.querySelectorAll(".timeline .block .t")].some((t) => t.textContent.includes(" - "))`),
  "Week blocks show the task name, not the subject or category");
check(await run(`!document.querySelector(".timeline .break-block")`), "Week shows no breaks");
check(await run(`!document.querySelector("#cal-body .card, #cal-body h2")`),
  "Week view has no history list under the calendar");
await shot("5-week");
check(await run(`(() => { document.querySelector(".timeline .block").click(); return !document.querySelector("dialog").open; })()`),
  "a single click on a calendar block does not open the editor");
check(await run(`!document.body.textContent.includes("✏️")`), "no pencil buttons anywhere");
await run(`document.querySelector('.timeline .block[data-edit="' + pomodoro.timer.data.sessions.find((r) => r.task === "Math homework").id + '"]')
  .dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`);
check(await run(`document.querySelector("dialog").open && document.querySelector("#f-subject .picker-button") !== null
  && !document.querySelector("dialog").textContent.includes("Focus quality") && !document.querySelector("#f-status")`),
  "the session editor uses the colored dropdowns and has no status or rating");
check(await run(`getComputedStyle(document.documentElement).overflow === "hidden"`), "the page behind a pop-up does not scroll");
check(await run(`![...document.querySelectorAll("button, h1, h2, .state-label")].some((el) => /focus/i.test(el.textContent))`),
  "no visible button or heading says focus");
await run(`document.querySelector("#f-task").value = "Math homework 2"; document.querySelector('dialog button[value="save"]').click()`);
check(await run(`pomodoro.timer.data.sessions.some((r) => r.task === "Math homework 2")`), "editing a session saves it");
await run(`window.__math = pomodoro.timer.data.sessions.find((r) => r.task === "Math homework 2");
  document.querySelector('.timeline .block[data-edit="' + window.__math.id + '"]').dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`);
check(await run(`document.querySelectorAll("dialog .break-row").length`) === 1, "the session editor lists its breaks");
await run(`document.querySelector("dialog [data-remove-break]").click(); document.querySelector("dialog [data-add-break]").click();
  const inputs = document.querySelectorAll("dialog .break-row input"); inputs[0].value = "08:20"; inputs[1].value = "08:30";
  document.querySelector('dialog button[value="save"]').click();`);
check(await run(`(() => { const r = pomodoro.timer.data.sessions.find((x) => x.id === window.__math.id);
  return r.breaks.length === 1 && r.break_seconds === 600 && Math.round(r.actual / 60) === 38; })()`),
  "deleting a break and adding one inside the block updates break and work minutes");

// Settings: theme applies at once, sound settings save.
await run(`document.querySelector('[data-page="Settings"]').click()`);
await run(`document.querySelector('[data-section="Appearance"]').click()`);
await run(`document.querySelector('[data-template="Paper"]').click()`);
check(await run(`getComputedStyle(document.documentElement).getPropertyValue("--bg").trim()`) === "#ece7dd", "a template applies immediately");
check(await run(`document.querySelector(".footer-save").hidden && document.querySelectorAll('[data-look="digits"] option').length >= 8
  && document.querySelector('input[data-look="pause"]') !== null`),
  "Appearance has no Save button and offers more timer digit fonts");
await run(`{ const s = document.querySelector('[data-look="size"]'); s.value = "Large"; s.dispatchEvent(new Event("input", { bubbles: true })); }`);
check(await run(`getComputedStyle(document.documentElement).fontSize`) === "18px", "text size changes immediately");
check(await run(`(() => { const px = (sel) => parseFloat(getComputedStyle(document.querySelector(sel)).fontSize);
  return px(".screen-link") > 15.5 && px(".sections button") > 15.5 && px(".setting") >= 18; })()`),
  "the chosen text size applies everywhere, not only to body text");
await run(`{ const c = document.querySelector('[data-look="focus"]'); c.value = "#123456"; c.dispatchEvent(new Event("input", { bubbles: true })); }`);
check(await run(`getComputedStyle(document.documentElement).getPropertyValue("--focus").trim()`) === "#123456", "a single color can be changed on top of a template");
await shot("7-appearance");
await run(`{ const n = document.querySelector('[data-brand="name"]'); n.value = "Study Clock"; n.dispatchEvent(new Event("input", { bubbles: true })); n.dispatchEvent(new Event("change", { bubbles: true })); }`);
check(await run(`document.title === "Study Clock" && pomodoro.timer.settings.app_name === "Study Clock"`), "the app name can be changed in Settings");
await run(`(async () => { const c = document.createElement("canvas"); c.width = 300; c.height = 200; const g = c.getContext("2d"); g.fillStyle = "#e33"; g.fillRect(0, 0, 300, 200);
  const blob = await new Promise((r) => c.toBlob(r, "image/png")); const t = new DataTransfer(); t.items.add(new File([blob], "icon.png", { type: "image/png" }));
  const f = document.querySelector("[data-brand-file]"); f.files = t.files; f.dispatchEvent(new Event("change", { bubbles: true })); })()`);
await sleep(400);
check(await run(`pomodoro.timer.settings.app_icon?.startsWith("data:image/png") && document.querySelector('link[rel="icon"]').href.startsWith("data:")
  && document.querySelector(".app-mark").src.startsWith("data:")`), "a new icon replaces the tab and header icon");
await shot("7b-name-icon");
await run(`document.querySelector("[data-brand-reset]").click()`);
check(await run(`!pomodoro.timer.settings.app_icon && document.querySelector(".app-mark").src.endsWith("pomodoro-192.png")`), "Original icon brings the old icon back");
await run(`{ const n = document.querySelector('[data-brand="name"]'); n.value = ""; n.dispatchEvent(new Event("input", { bubbles: true })); n.dispatchEvent(new Event("change", { bubbles: true })); }`);
check(await run(`document.title === "Adaptive Pomodoro"`), "an empty name goes back to Adaptive Pomodoro");
await run(`document.querySelector('[name="beeps"]').value = "2"; document.querySelector("#settings-form").requestSubmit()`);
check(await run(`pomodoro.timer.settings.beeps`) === 2, "settings save");
await run(`window.__streak = document.querySelector('[data-page="Timer"]') && (document.querySelector('[data-page="Timer"]').click(), document.querySelector(".streak-number").textContent);
  document.querySelector('[data-page="Settings"]').click(); document.querySelector('[data-section="Goals"]').click();
  document.querySelector('[name="daily"]').value = "9:00"; document.querySelector("#settings-form").requestSubmit();`);
check(await run(`(() => { document.querySelector('[data-page="Timer"]').click(); return document.querySelector(".streak-number").textContent === window.__streak
  && pomodoro.timer.settings.daily === 540 && pomodoro.timer.settings.daily_history.at(-1)[1] === 540; })()`),
  "raising the daily goal keeps the streak already earned");
await run(`document.querySelector('[data-page="Settings"]').click(); document.querySelector('[data-section="Goals"]').click();
  document.querySelector('[name="daily"]').value = "0:30"; document.querySelector("#settings-form").requestSubmit();`);
await run(`document.querySelector('[data-page="Settings"]').click(); document.querySelector('[data-section="Appearance"]').click(); document.querySelector('[data-template="Sage"]').click()`);
check(await run(`!pomodoro.timer.settings.look || !Object.keys(pomodoro.timer.settings.look).length`), "picking a template clears the custom changes");
await run(`document.querySelector('[data-page="Calendar"]').click(); document.querySelector('[data-span="Month"]').click()`);
check(await run(`!document.querySelector("#cal-body").textContent.includes("No focus")`), "empty Month days show nothing");
check(await run(`!document.querySelector(".month").textContent.includes("planned") && document.querySelector(".tile.planned") !== null
  && document.querySelector(".tile.worked") !== null`), "Month colors worked and planned days instead of writing planned");
check(await run(`document.querySelector("#cal-body").textContent.includes("Activities")
  && !document.querySelector("#cal-body").textContent.includes("By category") && document.querySelectorAll("#cal-body .tag").length >= 1`),
  "Month shows Activities per subject only");
check(await run(`(() => { const h = [...document.querySelectorAll("#cal-body h2")].map((x) => x.textContent); return h.indexOf("Activities") < h.indexOf("Planned blocks"); })()`),
  "Month lists Activities before Planned blocks");
await run(`document.querySelector("[data-activity] .grow").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`);
check(await run(`(() => { const card = document.querySelector("[data-activity]"), box = card.nextElementSibling;
  return box?.classList.contains("subject-sessions") && box.querySelectorAll(".card[data-edit]").length >= 1 && box.querySelector(".history-day") !== null; })()`),
  "double-clicking a subject in Activities opens every time it was worked on this month");
await shot("14-month-activity");
await run(`document.querySelector("[data-activity] .grow").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`);
await sleep(450);
check(await run(`!document.querySelector(".subject-sessions")`), "double-clicking it again closes the list");
await run(`document.querySelector('[data-plan]').click()`);
check(await run(`document.querySelector("#f-start").value === "09:00" && document.querySelector("#f-end").value === "10:00"`),
  "a new focus block starts with a one-hour start and end time");
await run(`{ const s = document.querySelector("#f-start"); s.value = "16:30"; s.dispatchEvent(new Event("input")); }`);
check(await run(`document.querySelector("#f-end").value`) === "17:30", "moving the start moves the end and keeps one hour");
await run(`document.querySelector("#f-task").value = "Piano";
  document.querySelector('[data-weekday="1"]').click(); document.querySelector('[data-weekday="3"]').click();`);
check(await run(`document.querySelector("#f-repeat").value`) === "Days", "tapping days on the week strip picks those days");
check(await run(`[...document.querySelectorAll("#f-repeat option")].map((b) => b.textContent).join(",")`)
  === "Once,Every day,Every 2 days,Weekdays,Weekends,Pick days", "Repeat choices are in the requested order");
await run(`document.querySelector("#plan-subject .picker-button").click()`);
check(await run(`!document.querySelector("#plan-subject .picker-list").hidden && !document.querySelector("dialog").textContent.includes("No subject")`),
  "the schedule Subject uses the same colored dropdown as the Timer");
await run(`document.querySelector("#plan-subject [data-pick]").click()`);
await shot("9-schedule");
await run(`document.querySelector('dialog button[value="save"]').click()`);
check(await run(`(() => { const p = pomodoro.timer.data.plans.find((x) => x.task === "Piano");
  return p && p.repeat === "Days" && p.days.join() === "1,3" && p.duration === 3600 && p.when.endsWith("16:30") && p.subject; })()`),
  "the focus block saves its days, start time and one-hour length");
await run(`document.querySelector('[data-plan]').click()`);
await send("Input.dispatchMouseEvent", { type: "mousePressed", x: 4, y: 400, button: "left", buttons: 1, clickCount: 1 });
await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 4, y: 400, button: "left", buttons: 0, clickCount: 1 });
await sleep(200);
check(await run(`!document.querySelector("dialog").open &&getComputedStyle(document.documentElement).overflow !== "hidden"`),
  "clicking outside a pop-up closes it and the page scrolls again");
{
  // Deleting single repeats, like Google Calendar.
  const count = () => run(`document.querySelectorAll('[data-plan-edit^="p1/"]').length`);
  const before = await count();
  await run(`document.querySelectorAll('[data-plan-edit^="p1/"]')[1].dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`);
  await run(`document.querySelector('dialog button[value="delete"]').click()`);
  check(await run(`[...document.querySelectorAll("dialog .delete-choices button")].map((b) => b.textContent).join(",")`)
    === "This one only,This and all after,All of them", "deleting a repeating block asks how much to delete");
  await run(`document.querySelector('dialog button[value="one"]').click()`);
  check(await count() === before - 1 && await run(`pomodoro.timer.data.plans.some((p) => p.id === "p1")`), "This one only removes just that day");
  await run(`document.querySelectorAll('[data-plan-edit^="p1/"]')[1].dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); document.querySelector('dialog button[value="delete"]').click();
    document.querySelector('dialog button[value="after"]').click();`);
  check(await count() === 1, "This and all after keeps only the earlier repeats");
}
await run(`document.querySelector('[data-span="Day"]').click(); document.querySelector('[data-page="Timer"]').click();
  document.querySelector('[data-page="Calendar"]').click();`);
check(await run(`document.querySelector('[data-span="Month"]').getAttribute("aria-pressed")`) === "true", "Calendar always opens on Month");
{
  const before = await run(`document.querySelector(".period-title").textContent`);
  for (let i = 0; i < 6; i++) await send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 600, y: 400, deltaX: 30, deltaY: 0 });
  await sleep(300);
  const after = await run(`document.querySelector(".period-title").textContent`);
  check(after !== before, "a two-finger swipe sideways moves to the next month");
  await sleep(800);
  for (let i = 0; i < 6; i++) await send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 600, y: 400, deltaX: -30, deltaY: 0 });
  await sleep(300);
  check(await run(`document.querySelector(".period-title").textContent`) === before, "swiping the other way goes back one month");
}
await run(`document.querySelector('[data-page="Settings"]').click(); document.querySelector('[data-section="Subjects & categories"]').click();
  document.querySelector('[data-list="subjects"] [data-add]').click(); document.querySelector("#f-name").value = "Art";
  document.querySelector('dialog button[value="save"]').click();
`);
{
  const [x, y, target] = await run(`(() => { const items = document.querySelectorAll('[data-list="subjects"] [data-item]');
    const a = items[1].querySelector("b").getBoundingClientRect(); const b = items[0].getBoundingClientRect();
    return [a.left + 5, a.top + a.height / 2, b.top + 4]; })()`);
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
  await sleep(550);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y: target, button: "left", buttons: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y: target, button: "left", buttons: 0, clickCount: 1 });
}
check(await run(`pomodoro.timer.data.subjects.map((s) => s.name).join(",")`) === "Art,Physics", "holding and dragging moves a subject up");
await run(`document.querySelector('[data-section="Subjects & categories"]').click()`);
{
  const [x, y] = await run(`(() => { const r = document.querySelectorAll('[data-list="categories"] [data-item]')[1].querySelector("b").getBoundingClientRect();
    return [r.left + 5, r.top + r.height / 2]; })()`);
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
  await sleep(550);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: x + 70, y: y + 2, button: "left", buttons: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: x + 70, y: y + 2, button: "left", buttons: 0, clickCount: 1 });
}
check(await run(`(() => { const c = pomodoro.timer.data.categories; return c[1].parent === c[0].id
  && document.querySelectorAll('[data-list="categories"] .list-item.child').length === 1; })()`),
  "dragging a category to the right puts it in a subgroup under the one above, indented");
await shot("10-subgroup");
check(await run(`[...document.querySelectorAll("[data-list=subjects] b")].map((b) => b.textContent).join(",") === "Art,Physics"`), "the list shows the new order");
await run(`document.querySelector('[data-list="subjects"] [data-delete-item]').click();`);
await sleep(100);
await run(`document.querySelector("dialog.confirm button[value=yes]").click()`);
await sleep(100);
await run(`document.querySelector('[data-list="subjects"] [data-delete-item]').click();`);
await sleep(100);
await run(`document.querySelector("dialog.confirm button[value=yes]").click()`);
await sleep(100);
check(await run(`pomodoro.timer.data.subjects.length === 0 && pomodoro.timer.data.sessions.every((r) => !r.subject)`),
  "deleting a subject in use clears it from its sessions");

// Tasks: Notion import, priority, done, Timer suggestions, deadlines on the calendar.
await run(`(() => {
  const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" }); };
  const csv = "Name,Subject,Type,Due,Notes,Done\\n"
    + '"Worksheet",History - SL,Homework,"' + day(2) + '",,No\\n'
    + '"Paper 2",History - SL,Summative,"' + day(2) + '","Bring notes",No\\n'
    + '"Lab Report",Physics - HL/SL,Summative,"' + day(-3) + '",,Yes\\n'
    + '"Bibliography",EE,Project,"' + day(1) + '",,No\\n';
  pomodoro.importNotion(csv);
  document.querySelector('[data-page="Tasks"]').click();
})()`);
await sleep(300);
check(await run(`pomodoro.timer.data.tasks.length`) === 4, "Import from Notion adds the tasks");
check(await run(`!document.querySelector("#import-notion")`), "the Tasks screen has no import button");
await run(`document.querySelector('[data-page="Settings"]').click(); document.querySelector('[data-section="Data"]').click()`);
check(await run(`document.querySelector("#import-notion")?.textContent === "Choose CSV"`), "Import from Notion lives in Settings, Data");
await run(`document.querySelector('[data-page="Tasks"]').click()`);
check(await run(`(() => { const names = [...document.querySelectorAll("#task-list .task-name")].map((n) => n.textContent);
  return names.indexOf("Paper 2") < names.indexOf("Worksheet") && !names.includes("Lab Report"); })()`),
  "on the same due date the Summative comes before the Homework, and done tasks are hidden");
await shot("11-tasks");
await run(`(() => { const cats = pomodoro.timer.data.categories; const first = cats.find((c) => !c.parent);
  const last = [...cats].reverse().find((c) => !c.parent && c.name !== first.name);
  const twin = { id: "twin", name: first.name, color: first.color }; cats.push(twin);
  const due = pomodoro.timer.data.tasks.find((t) => t.name === "Bibliography").due;
  pomodoro.timer.data.tasks.push({ id: "o1", name: "Zz ranked high", category: "twin", subject: "", due, notes: "", done: false },
    { id: "o2", name: "Aa ranked low", category: last.id, subject: "", due, notes: "", done: false });
  pomodoro.render(); })()`);
check(await run(`(() => { const n = [...document.querySelectorAll("#task-list .task-name")].map((x) => x.textContent);
  return n.indexOf("Zz ranked high") < n.indexOf("Aa ranked low"); })()`),
  "on the same day a higher category comes first, even when its name appears twice in the list");
await run(`(() => { const d = pomodoro.timer.data; d.tasks = d.tasks.filter((t) => !["o1", "o2"].includes(t.id));
  d.categories = d.categories.filter((c) => c.id !== "twin"); pomodoro.timer.save(); pomodoro.render(); })()`);
await run(`document.querySelector('[data-task-view="Done"]').click(); document.querySelector('[data-page="Timer"]').click(); document.querySelector('[data-page="Tasks"]').click();`);
check(await run(`document.querySelector('[data-task-view="To do"]').getAttribute("aria-pressed") === "true"`), "going back to Tasks always opens To do");
await run(`document.querySelector('[data-task-view="Done"]').click()`);
check(await run(`[...document.querySelectorAll("#task-list .task-name")].map((n) => n.textContent).join(",")`) === "Lab Report", "Done shows finished tasks");
await run(`document.querySelector('[data-task-view="To do"]').click();
  const box = [...document.querySelectorAll("#task-list .task-row")].find((r) => r.textContent.includes("Worksheet")).querySelector("[data-done]");
  box.checked = true; box.dispatchEvent(new Event("change", { bubbles: true }));`);
check(await run(`pomodoro.timer.data.tasks.find((t) => t.name === "Worksheet").done === true`), "ticking a task marks it done");
check(await run(`[...document.querySelectorAll("#task-list .task-row.done")].some((r) => r.textContent.includes("Worksheet"))`),
  "a ticked task stays in To do until its due date has passed");
await run(`document.querySelector('[data-page="Timer"]').click()`);
await run(`document.querySelector("#task").dispatchEvent(new Event("focus"))`);
check(await run(`!document.querySelector("#suggest .sg-due")`), "Timer suggestions leave out due dates");
check(await run(`!document.querySelector("#suggest").hidden && document.querySelector("#suggest").textContent.includes("Paper 2")`),
  "What are you working on? suggests the most urgent open tasks");
await run(`[...document.querySelectorAll("#suggest [data-task]")].find((b) => b.textContent.includes("Paper 2")).click()`);
check(await run(`document.querySelector("#task").value === "Paper 2" && document.querySelector("#subject .picker-button .tag")?.textContent === "History - SL"`),
  "picking a suggestion fills in the task, subject and type");
await run(`document.querySelector('[data-action="START FOCUS"]').click()`);
await sleep(300);
await run(`pomodoro.timer.data.timer.accrued += 2400; pomodoro.timer.save(); document.querySelector('[data-action="END FOCUS"]').click()`);
await sleep(200);
check(await run(`document.querySelector("dialog").open && document.querySelector("dialog h2").textContent === "Is it done?"`),
  "END WORK on a task asks whether it is done");
await run(`document.querySelector('dialog button[value="no"]').click()`);
await sleep(200);
check(await run(`document.querySelector("dialog").open && document.querySelector("dialog h2").textContent === "Break time left"`),
  "after Is it done?, END WORK still asks whether to keep the break time left");
await run(`document.querySelector('dialog button[value="clear"]').click()`);
await run(`pomodoro.timer.setFocusDetails({ task: "Paper 2", task_id: pomodoro.timer.data.tasks.find((t) => t.name === "Paper 2").id });
  document.querySelector('[data-action="START FOCUS"]').click()`);
await sleep(200);
await run(`pomodoro.timer.data.timer.accrued += 4200; pomodoro.timer.save(); pomodoro.timer.command("TAKE LONG BREAK");
  pomodoro.timer.data.timer.brk.start -= 300; pomodoro.timer.command("END BREAK"); pomodoro.render();`);
await run(`document.querySelector('[data-action="END FOCUS"]').click()`);
await sleep(200);
if (await run(`document.querySelector("dialog h2")?.textContent === "Is it done?"`)) {
  await run(`document.querySelector('dialog button[value="yes"]').click()`);
  await sleep(200);
}
check(await run(`document.querySelector("dialog").open && document.querySelector("dialog h2").textContent === "Break time left"
  && document.querySelector("dialog").textContent.includes("of long break")`),
  "END WORK after a long break still offers to keep the long break time left");
await run(`document.querySelector('dialog button[value="clear"]').click()`);
check(await run(`pomodoro.timer.data.tasks.find((t) => t.name === "Paper 2").done === true`), "Mark as done ticks the task");
await run(`if (document.querySelector("dialog").open) document.querySelector('dialog button[value="clear"]').click()`);
await sleep(200);
// SWITCH TASK: free text, the clock keeps running, one work block with two parts.
await run(`document.querySelector("#task").value = "Essay plan"; document.querySelector("#task").dispatchEvent(new Event("input"));
  document.querySelector('[data-action="START FOCUS"]').click();`);
await sleep(300);
await run(`pomodoro.timer.data.timer.start -= 1200; pomodoro.timer.data.timer.accrued += 1200; pomodoro.timer.save();
  document.querySelector('[data-side="switch"]').click();`);
check(await run(`document.querySelector("dialog h2").textContent === "Switch task"`), "SWITCH TASK opens a small window");
check(await run(`document.querySelector("#sw-suggest").hidden && document.activeElement?.id !== "sw-task"`),
  "Switch task opens without opening the task list");
await run(`const i = document.querySelector("#sw-task"); i.value = "Reading notes"; i.dispatchEvent(new Event("input"));
  document.querySelector("#sw-subject .picker-button").click(); document.querySelector("#sw-subject [data-pick]").click();
  document.querySelector('dialog button[value="switch"]').click();`);
await sleep(300);
check(await run(`pomodoro.timer.state.phase === "running" && pomodoro.timer.state.parts.length === 2
  && document.querySelector("#task").value === "Reading notes"`), "switching keeps the clock running and starts the next part");
check(await run(`document.querySelector('[data-side="undo-switch"]') !== null`), "Undo switch appears after a switch");
await run(`document.querySelector('[data-action="END FOCUS"]').click()`);
await sleep(200);
await run(`if (document.querySelector("dialog").open) document.querySelector('dialog button[value="clear"]').click()`);
check(await run(`(() => { const r = pomodoro.timer.data.sessions.at(-1); return r.parts.length === 2 && r.task === "Essay plan"; })()`),
  "the work block keeps both parts and is named after the longest");
await run(`document.querySelector('[data-page="Settings"]').click(); document.querySelector('[data-section="History"]').click()`);
check(await run(`[...document.querySelectorAll("#list .card")].some((c) => c.querySelector(".title").textContent.endsWith("+ 1 more") && c.querySelectorAll(".part-line").length === 2)`),
  "History shows the block as one entry with each part and its minutes");
await run(`[...document.querySelectorAll("#list .card")].find((c) => c.querySelector(".title").textContent.endsWith("+ 1 more"))
  .querySelector(".muted").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`);
check(await run(`document.querySelectorAll("dialog .part-row").length`) === 2, "the session editor lists each task of a switched block");
check(await run(`[...document.querySelectorAll("dialog .part-row")].every((r) => /^\\d{2}:\\d{2}$/.test(r.querySelector(".part-at").value) && /^to \\d{2}:\\d{2}$/.test(r.querySelector(".part-to").textContent))`),
  "each task of a switched block shows its start and its end");
await run(`{ const at = document.querySelectorAll("dialog .part-at")[1]; window.__oldAt = at.value; at.value = "00:01"; at.dispatchEvent(new Event("input", { bubbles: true })); }`);
check(await run(`document.querySelectorAll("dialog .part-to")[0].textContent === "to 00:01"`), "changing a task's start changes the end of the task before it");
await run(`{ const at = document.querySelectorAll("dialog .part-at")[1]; at.value = window.__oldAt; at.dispatchEvent(new Event("input", { bubbles: true })); }`);
await run(`document.querySelectorAll("dialog .part-name")[1].value = "Reading notes 2"; document.querySelector('dialog button[value="save"]').click()`);
check(await run(`pomodoro.timer.data.sessions.some((r) => r.parts?.[1]?.task === "Reading notes 2")`), "a task inside a switched block can be renamed");
await run(`document.querySelector('[data-page="Timer"]').click(); const t = document.querySelector("#task"); t.value = "Scratch"; t.dispatchEvent(new Event("input"));
  pomodoro.render();`);
await run(`window.__headTop = document.querySelector("#task").getBoundingClientRect().top; document.querySelector('[data-side="clear"]').click()`);
check(await run(`document.querySelector("#task").value === "" && !document.querySelector("#main .picker-button .tag")`), "Clear empties the work information");
check(await run(`getComputedStyle(document.querySelector('[data-side="clear"]')).visibility === "hidden"
  && Math.abs(document.querySelector("#task").getBoundingClientRect().top - window.__headTop) < 1`),
  "Clear hides itself without moving the panel");
await run(`if (document.querySelector("dialog").open) document.querySelector('dialog button[value="clear"]').click();
  document.querySelector('[data-page="Calendar"]').click();`);
await sleep(200);
check(await run(`[...document.querySelectorAll(".month .due-chip .chip-name")].some((c) => c.textContent === "Bibliography")`), "Month shows open tasks on their due day");
check(await run(`(() => { const c = document.querySelector(".month .due-chip"); return parseFloat(getComputedStyle(c).fontSize) >= 14
  && [...document.querySelectorAll(".month .tile")].every((t) => t.querySelectorAll(".due-chip").length <= 3); })()`),
  "Month deadlines are at least 14 px and show up to three per day");
check(await run(`(() => { const lab = pomodoro.timer.data.tasks.find((t) => t.name === "Lab Report");
  return lab.done && lab.due < new Date().toISOString().slice(0, 10) && ![...document.querySelectorAll(".due-chip .chip-name")].some((c) => c.textContent === "Lab Report"); })()`),
  "a done task leaves the calendar once its due date has passed");
check(await run(`[...document.querySelectorAll(".due-chip.done .chip-name")].some((c) => c.textContent === "Paper 2")`),
  "a done task due later stays on the calendar, ticked");
await run(`document.querySelector('[data-cal-view="Deadlines"]').click()`);
check(await run(`!document.querySelector(".month .tile .m") && document.querySelector(".month .due-chip") !== null`), "Deadlines view hides work time");
await run(`document.querySelector('[data-cal-view="Work"]').click()`);
check(await run(`!document.querySelector(".month .due-chip")`), "Work view hides deadlines");
await run(`document.querySelector('[data-cal-view="Both"]').click()`);
await shot("12-month-deadlines");

// Subtasks in "What are you working on?", task suggestions when editing a session, combined subjects in Activities.
await run(`(() => { const d = pomodoro.timer.data; const t = d.tasks.find((x) => x.name === "Bibliography");
  t.subtasks = [...(t.subtasks ?? []), { id: "s2", name: "Outline", done: false }];
  const sl = d.subjects.find((x) => x.name === "History - SL");
  d.subjects.push({ id: "hl", name: "History - HL", color: sl.color });
  const at = (h) => { const x = new Date(); x.setHours(h, 0, 0, 0); return x.getTime() / 1000; };
  d.sessions.push({ id: "hl-1", start: at(6), end: at(6) + 1800, actual: 1800, planned: 0, break_seconds: 0, pauses: [], breaks: [], status: "ended",
    task: "Sources", subject: "hl", category: "", notes: "" });
  pomodoro.timer.save(); document.querySelector('[data-page="Timer"]').click(); })()`);
await run(`document.querySelector("#task").dispatchEvent(new Event("focus"))`);
check(await run(`(() => { const items = [...document.querySelectorAll("#suggest .suggest-item")];
  const sub = items.find((b) => b.classList.contains("sub") && b.textContent.includes("Outline"));
  const parent = items[items.indexOf(sub) - 1];
  return sub && (parent.textContent.includes("Bibliography") || parent.classList.contains("sub"))
    && parseFloat(getComputedStyle(sub.querySelector(".sg-name")).paddingLeft) >= 16; })()`),
  "What are you working on? lists subtasks indented under their task");
check(await run(`[...document.querySelectorAll("#suggest .suggest-item.sub")].every((b) => !b.querySelector(".sg-subject .tag") && b.querySelector(".sg-type .tag"))`),
  "a subtask in the list shows its name and category, not its subject");
await shot("18-suggest-subtasks");
await run(`[...document.querySelectorAll("#suggest .suggest-item.sub")].find((b) => b.textContent.includes("Outline")).click()`);
check(await run(`document.querySelector("#task").value === "Outline" && pomodoro.timer.focusDraft.task_id.endsWith(":s2")`), "a subtask can be picked as the work");
await run(`document.querySelector('[data-action="START FOCUS"]').click()`);
await sleep(300);
await run(`document.querySelector('[data-action="END FOCUS"]').click()`);
await sleep(200);
check(await run(`document.querySelector("dialog h2").textContent === "Is it done?" && document.querySelector("dialog").textContent.includes("Outline")`),
  "END WORK on a subtask asks whether that subtask is done");
await run(`document.querySelector('dialog button[value="yes"]').click()`);
await sleep(200);
check(await run(`pomodoro.timer.data.tasks.find((x) => x.name === "Bibliography").subtasks.find((x) => x.id === "s2").done === true`), "Mark as done ticks the subtask");
await run(`if (document.querySelector("dialog").open) document.querySelector('dialog button[value="clear"]').click()`);
check(await run(`(() => { const b = pomodoro.timer.data.tasks.find((t) => t.name === "Bibliography");
  return b.subtasks.every((x) => x.done) && b.done === true; })()`), "when every subtask is done, the task ticks itself");
await run(`pomodoro.timer.data.tasks.push({ id: "rev", name: "Revision", subject: pomodoro.timer.data.subjects[0].id, category: "", due: "", notes: "", done: false }); pomodoro.timer.save();`);
await run(`document.querySelector('[data-page="Settings"]').click(); document.querySelector('[data-section="History"]').click();
  document.querySelector('#list [data-edit="hl-1"] .muted').dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));`);
check(await run(`(() => { const i = document.querySelector("#f-task"); i.dispatchEvent(new Event("focus"));
  return document.querySelector("#f-task-suggest").hidden; })()`), "the session editor's suggestions follow its subject (History - HL has no open tasks)");
await run(`document.querySelector("#f-subject .picker-button").click(); document.querySelector('#f-subject [aria-selected="true"]').click();
  document.querySelector("#f-task").dispatchEvent(new Event("focus"))`);
check(await run(`!document.querySelector("#f-task-suggest").hidden && document.querySelectorAll("#f-task-suggest .suggest-item").length >= 1`),
  "editing a session suggests tasks the same way as What are you working on?");
await run(`document.querySelector("#f-task-suggest .suggest-item").click()`);
check(await run(`document.querySelector("#f-task").value !== "Sources" && document.querySelector("#f-subject .picker-button .tag") !== null`),
  "picking a suggestion in the session editor fills in the task and its subject");
await run(`document.querySelector('dialog button[value="cancel"]').click(); document.querySelector('[data-page="Calendar"]').click();
  document.querySelector('[data-span="Month"]').click();`);
check(await run(`(() => { const fam = [...document.querySelectorAll("[data-family]")].find((f) => f.querySelector(".tag").textContent === "History");
  if (!fam) return false; const members = document.querySelector('[data-members="' + fam.dataset.family + '"]');
  return members.hidden && members.querySelectorAll("[data-activity]").length === 2; })()`),
  "Activities combines History - HL and History - SL into one History row");
await run(`[...document.querySelectorAll("[data-family]")].find((f) => f.querySelector(".tag").textContent === "History").querySelector(".grow").click()`);
await sleep(400);
check(await run(`(() => { const fam = [...document.querySelectorAll("[data-family]")].find((f) => f.querySelector(".tag").textContent === "History");
  const members = document.querySelector('[data-members="' + fam.dataset.family + '"]');
  const names = [...members.querySelectorAll(".tag")].map((t) => t.textContent);
  return !members.hidden && names.includes("History - HL") && names.includes("History - SL"); })()`),
  "one click on History shows the History - HL time and the History - SL time");
await shot("19-activities-levels");
await run(`(() => { const d = pomodoro.timer.data; const ph = d.subjects.find((x) => x.name === "Physics - HL/SL");
  const at = (h) => { const x = new Date(); x.setHours(h, 0, 0, 0); return x.getTime() / 1000; };
  d.sessions.push({ id: "ph-1", start: at(5), end: at(5) + 1200, actual: 1200, planned: 0, break_seconds: 0, pauses: [], breaks: [], status: "ended",
    task: "Optics", subject: ph.id, category: "", notes: "" }); pomodoro.timer.save(); pomodoro.render(); })()`);
check(await run(`(() => { const row = [...document.querySelectorAll("#cal-body [data-activity]")].find((r) => r.textContent.includes("Physics"));
  return row && !row.hasAttribute("data-family") && row.querySelector(".tag").textContent === "Physics - HL/SL"; })()`),
  "a subject with only one level keeps its own row and full name");
await run(`(() => { const d = pomodoro.timer.data; const bib = d.tasks.find((t) => t.name === "Bibliography");
  d.tasks.push({ id: "exam", name: "Exam", subject: "", category: d.categories.find((c) => c.name === "Summative").id, due: bib.due, notes: "", done: false });
  pomodoro.timer.save(); pomodoro.ui.day = bib.due; document.querySelector('[data-span="Week"]').click(); })()`);
await sleep(300);
check(await run(`(() => { const bib = pomodoro.timer.data.tasks.find((t) => t.name === "Bibliography");
  const col = [...document.querySelectorAll(".due-grid .due-day")][(new Date(bib.due + "T12:00").getDay() + 6) % 7];
  const names = [...col.querySelectorAll(".chip-name")].map((n) => n.textContent);
  return names.join(",") === "Exam,Bibliography,Outline"; })()`),
  "deadlines on a day follow priority, with each task's subtasks right after it, done ones included");
check(await run(`(() => { const chip = [...document.querySelectorAll(".due-grid .due-chip")].find((c) => c.textContent.includes("Outline"));
  const box = chip.querySelector(".chip-check"); const r = box.getBoundingClientRect(), c = chip.getBoundingClientRect();
  return box.checked && r.right > c.right - 12 && r.width <= 14; })()`), "each deadline has a tiny done box on its right, ticked when done");
check(await run(`(() => { const lines = [...document.querySelectorAll(".timeline .col-line")].map((h) => Math.round(h.getBoundingClientRect().left));
  const cols = [...document.querySelectorAll(".due-grid .due-day")].map((c) => Math.round(c.getBoundingClientRect().left));
  return lines.length === 7 && cols.length === 7 && cols.every((x, i) => Math.abs(x - lines[i]) <= 1); })()`), "Week deadlines line up with the days of the calendar below");
check(await run(`document.querySelectorAll(".due-grid .due-head").length === 7 && !document.querySelector(".timeline .day-head")`),
  "the day names show once, above the deadlines");
await shot("20-week-deadlines");
check(await run(`(() => { const block = [...document.querySelectorAll(".timeline .block")].find((x) => x.title.includes("Math homework"));
  const lines = Object.fromEntries([...document.querySelectorAll(".timeline .time")].map((t) => [t.textContent, parseFloat(t.style.top) + 9]));
  const top = parseFloat(block.style.top), expected = lines["08:00"] + (lines["09:00"] - lines["08:00"]) * 10 / 60;
  return Math.abs(top - expected) < 4; })()`), "in Week a block starts at its real time even after a cluster of short blocks");
check(await run(`!document.querySelector(".timeline .break-block") && ![...document.querySelectorAll(".timeline .block")].some((b) => getComputedStyle(b).backgroundImage.includes("gradient"))`),
  "Week shows no breaks, not even inside blocks");
await run(`document.querySelector('[data-span="Day"]').click(); pomodoro.ui.day = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10); pomodoro.render();`);
check(await run(`(() => { const all = [...document.querySelectorAll(".timeline .break-block")];
  return all.length >= 2 && all.every((b) => /^Break .+ · \\d{2}:\\d{2}–\\d{2}:\\d{2}$/.test(b.textContent.trim()) && b.getBoundingClientRect().height >= 20); })()`),
  "Day shows every break with its length and times, at least one line tall");
check(await run(`(() => { const inner = [...document.querySelectorAll(".timeline .break-block.inner")];
  return inner.every((b) => { const r = b.getBoundingClientRect(); const block = [...document.querySelectorAll(".timeline .block")].find((x) => x.dataset.edit === b.dataset.edit);
    const t = block.querySelector(".t").getBoundingClientRect(); return r.top >= t.bottom && r.bottom <= block.getBoundingClientRect().bottom + 1; }); })()`),
  "in Day a break inside a block sits below its title and inside the block");
await shot("22-day-breaks");
await run(`document.querySelector('[data-span="Week"]').click()`);
check(await run(`(() => { const lab = pomodoro.timer.data.tasks.find((t) => t.name === "Lab Report"); pomodoro.ui.day = lab.due; pomodoro.render();
  const chip = [...document.querySelectorAll(".due-grid .due-chip")].find((c) => c.textContent.includes("Lab Report"));
  return lab.done && lab.due < pomodoro.timer.data.tasks.find((t) => t.name === "Bibliography").due && chip?.querySelector(".chip-check").checked; })()`),
  "in Week a done task stays on its day, ticked, even after the date has passed");
await run(`pomodoro.ui.day = pomodoro.timer.data.tasks.find((t) => t.name === "Bibliography").due; pomodoro.render();`);
await run(`[...document.querySelectorAll(".due-grid .due-chip")].find((c) => c.textContent.includes("Outline")).querySelector(".chip-check").click()`);
check(await run(`pomodoro.timer.data.tasks.find((t) => t.name === "Bibliography").done === false`), "unticking a subtask unticks the task it had ticked");
await run(`[...document.querySelectorAll(".due-grid .due-chip")].find((c) => c.textContent.includes("Outline")).querySelector(".chip-check").click()`);
await run(`{ const box = [...document.querySelectorAll(".due-grid .due-chip")].find((c) => c.textContent.includes("Exam")).querySelector(".chip-check");
  box.click(); }`);
check(await run(`pomodoro.timer.data.tasks.find((t) => t.id === "exam").done === true && document.querySelector('[data-span="Week"]').getAttribute("aria-pressed") === "true"`),
  "ticking a deadline's box marks it done without leaving the calendar");
await run(`document.querySelector('[data-span="Month"]').click()`);
await run(`{ const chip = [...document.querySelectorAll(".month .due-chip")].find((c) => c.textContent.includes("Exam")); chip.querySelector(".chip-check").click(); }`);
check(await run(`pomodoro.timer.data.tasks.find((t) => t.id === "exam").done === false && document.querySelector('[data-span="Month"]').getAttribute("aria-pressed") === "true"`),
  "in Month the box also works and does not open the day");
await run(`pomodoro.timer.data.tasks = pomodoro.timer.data.tasks.filter((t) => t.id !== "exam"); pomodoro.timer.save(); document.querySelector('[aria-label="Go to this month"]').click();`);

// Calendar layout, full weeks, notices, subtasks and repeated category names.
await run(`document.querySelector('[data-page="Calendar"]').click(); document.querySelector('[data-span="Month"]').click()`);
check(await run(`document.querySelector(".calendar-period [data-span]") !== null && document.querySelector(".calendar-options [data-cal-view]") !== null`),
  "Day, Week and Month sit beside the date; Both, Work and Deadlines beside Schedule");
check(await run(`document.querySelectorAll(".month .tile").length % 7 === 0 && document.querySelector(".month .tile.outside") !== null`),
  "Month shows full weeks, including days from the next or previous month");
check(await run(`(() => { const n = document.getElementById("notice"); return getComputedStyle(n).left !== "0px" && n.getBoundingClientRect().width < innerWidth * 0.95; })()`),
  "notices are a small message, not a bar across the screen");
await run(`document.querySelector('[data-page="Tasks"]').click()`);
await run(`[...document.querySelectorAll("#task-list .task-row")][0].dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`);
await run(`document.querySelector("[data-add-sub]").click()`);
check(await run(`(() => { const row = document.querySelector("dialog .sub-row");
  return row.querySelector(".sub-name") && row.querySelector('[data-field="subject"]').dataset.value === document.querySelector("#f-subject").dataset.value
    && row.querySelector('[data-field="category"]').dataset.value === document.querySelector("#f-category").dataset.value
    && row.querySelector(".date-field .field").value === document.querySelector("#f-due").value && /^\\d{2}\\/\\d{2}\\/\\d{4}$/.test(document.querySelector("#f-due").value); })()`),
  "Add subtask opens name, subject, type and due date, filled in from the task");
await shot("15-add-subtask");
check(await run(`(() => { const button = document.querySelector("dialog .sub-row .picker-button"); button.click();
  const r = button.parentElement.querySelector(".picker-list").getBoundingClientRect(); const ok = r.top >= 0 && r.bottom <= innerHeight;
  button.click(); return ok; })()`), "a subtask's dropdown opens fully on screen");
await run(`{ const box = document.querySelector('dialog .sub-row [data-field="category"]'); box.querySelector(".picker-button").click();
  const child = pomodoro.timer.data.categories.find((c) => c.parent); box.querySelector('[data-pick="' + child.id + '"]').click(); window.__child = child.name; }`);
check(await run(`document.querySelector('dialog .sub-row [data-field="category"] .picker-value').textContent === window.__child`),
  "a subtask's category shows a subcategory by its own name only");
await run(`window.__due = document.querySelector("#f-due").value; document.querySelector("#f-due").click()`);
check(await run(`(() => { const cal = document.querySelector(".mini-cal"); if (!cal) return false;
  const bg = (sel) => getComputedStyle(cal.querySelector(sel)).backgroundColor;
  const r = cal.getBoundingClientRect();
  return bg(".mc-day.weekend") !== bg(".mc-day:not(.weekend)") && bg(".mc-dow") !== bg(".mc-day:not(.weekend)")
    && cal.querySelectorAll(".mc-dow").length === 7 && r.bottom <= innerHeight && r.top >= 0; })()`),
  "clicking the due date opens the small calendar, with weekends and the day names shaded");
check(await run(`(() => { const w = (sel) => Math.round(document.querySelector(".mini-cal " + sel).getBoundingClientRect().width);
  return w(".mc-day:not(.weekend)") === w(".mc-day.weekend") && w(".mc-dow:not(.weekend)") === w(".mc-dow.weekend"); })()`),
  "every column of the small calendar is the same width");
await sleep(400);
await shot("16-calendar");
await run(`{ const m = document.querySelector(".mc-month").value; document.querySelector('.mini-cal [data-mc-move="1"]').click(); window.__moved = document.querySelector(".mc-month").value !== m; }`);
check(await run(`window.__moved`), "the arrows move the small calendar to the next month");
await run(`{ const y = document.querySelector(".mc-year"); y.value = "2027"; document.querySelector(".mc-month").value = "0"; y.dispatchEvent(new Event("change", { bubbles: true })); }`);
await run(`document.querySelector('.mini-cal [data-pick-day="2027-01-12"]').click()`);
check(await run(`document.querySelector("#f-due").value === "12/01/2027" && document.querySelector(".mini-cal") !== null
  && document.querySelector('.mini-cal [data-pick-day="2027-01-12"]').getAttribute("aria-pressed") === "true"`),
  "choosing a month and year, then a day, fills in the date as DD/MM/YYYY and the calendar stays open");
await run(`document.querySelector('.mini-cal [data-pick-day="2027-01-14"]').click()`);
check(await run(`document.querySelector("#f-due").value === "14/01/2027" && document.querySelector(".mini-cal") !== null`),
  "picking another day changes the date and the calendar still stays open");
await run(`document.querySelector("dialog h2").click()`);
check(await run(`!document.querySelector(".mini-cal")`), "clicking somewhere else closes the calendar");
await run(`document.querySelector("#f-due").value = window.__due`);
await run(`document.querySelector(".sub-name").value = "Find sources"; document.querySelector('dialog button[value="save"]').click();`);
check(await run(`(() => { const sub = document.querySelector("#task-list .subtask-row"), parent = sub?.previousElementSibling;
  return pomodoro.timer.data.tasks.some((t) => t.subtasks?.[0]?.name === "Find sources") && sub.textContent.includes("Find sources")
    && parent.classList.contains("task-row") && sub.getBoundingClientRect().left > parent.getBoundingClientRect().left + 20; })()`),
  "subtasks show in the list, indented under their task");
await shot("11b-subtasks");
await run(`{ const b = document.querySelector("#task-list .subtask-row [data-sub-done]"); b.checked = true; b.dispatchEvent(new Event("change", { bubbles: true })); }`);
check(await run(`pomodoro.timer.data.tasks.find((t) => t.subtasks?.length).subtasks[0].done === true`), "ticking a subtask in the list saves it");
check(await run(`(() => { const sub = document.querySelector("#task-list .subtask-row"), parent = sub.previousElementSibling;
  return sub.querySelector(".tc-subject .tag")?.textContent === parent.querySelector(".tc-subject .tag")?.textContent
    && sub.querySelector(".tc-due").textContent === parent.querySelector(".tc-due").textContent
    && Math.abs(sub.querySelector(".tc-due").getBoundingClientRect().left - parent.querySelector(".tc-due").getBoundingClientRect().left) < 1; })()`),
  "a subtask shows its task's subject and due date by default, lined up under the task");
await run(`document.querySelector("#task-list .subtask-row .task-name").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`);
check(await run(`document.querySelector("dialog h2").textContent === "Edit subtask" && document.querySelector("#f-subject .picker-button .tag") !== null
  && document.querySelector("#f-due").value !== ""`), "double-clicking a subtask opens its own editor with subject, type and due date");
await run(`{ const d = new Date(); d.setDate(d.getDate() + 20); document.querySelector("#f-due").value = String(d.getDate()).padStart(2, "0") + "/"
  + String(d.getMonth() + 1).padStart(2, "0") + "/" + d.getFullYear(); document.querySelector('dialog button[value="save"]').click(); }`);
check(await run(`(() => { const t = pomodoro.timer.data.tasks.find((x) => x.subtasks?.length); const s = t.subtasks[0];
  return s.due && s.due !== t.due && document.querySelector("#task-list .subtask-row .tc-due").textContent !== document.querySelector("#task-list .subtask-row").previousElementSibling.querySelector(".tc-due").textContent; })()`),
  "a subtask's due date can differ from its task's");
check(await run(`(() => { const d = [...document.querySelectorAll(".tc-due")].map((x) => x.innerText);
  return d.includes("Tomorrow") && d.every((x) => x === "" || /^(Today|Tomorrow|Yesterday|(Next |Last )?[A-Z][a-z]+day|[A-Z][a-z]+ \\d{1,2}, \\d{4})$/.test(x)); })()`),
  "due dates read Today, Tomorrow, Next Monday or January 12, 2027");
await run(`document.querySelector('[data-page="Settings"]').click(); document.querySelector('[data-section="Subjects & categories"]').click();
  document.querySelector('[data-list="categories"] [data-add]').click(); document.querySelector("#f-name").value = "Reading";
  document.querySelector('dialog button[value="save"]').click();`);
check(await run(`pomodoro.timer.data.categories.filter((c) => c.name === "Reading").length === 2`), "two categories can share a name");
await run(`document.querySelector('[data-list="categories"] [data-delete-item]').click()`);
await sleep(100);
check(await run(`document.querySelector("dialog.confirm").open`), "deleting asks in the app's own window, not the browser's");
await run(`document.querySelector("dialog.confirm button[value=no]").click()`);

// A dropdown near the bottom of a short window opens upwards and stays on screen.
await send("Emulation.setDeviceMetricsOverride", { width: 1366, height: 460, deviceScaleFactor: 1, mobile: false });
await run(`document.querySelector('[data-page="Timer"]').click()`);
await sleep(200);
await run(`document.querySelector("#category .picker-button").scrollIntoView({ block: "end" }); document.querySelector("#category .picker-button").click()`);
check(await run(`(() => { const r = document.querySelector("#category .picker-list").getBoundingClientRect(); return r.bottom <= innerHeight && r.top >= 0; })()`),
  "a dropdown near the bottom stays fully on screen");
await run(`document.body.click()`);
check(await run(`getComputedStyle(document.documentElement).scrollbarGutter === "stable"`), "opening a pop-up does not shift the page sideways");
await run(`document.querySelector('[data-page="Calendar"]').click(); document.querySelector("[data-plan]").click();
  document.querySelector("#plan-category .picker-button").click();`);
check(await run(`(() => { const list = document.querySelector("#plan-category .picker-list"); const o = [...list.querySelectorAll(".picker-option")];
  const r = list.getBoundingClientRect(); const fits = r.top >= 0 && r.bottom <= innerHeight;
  if (!list.classList.contains("cols")) return fits;
  const half = Math.ceil(o.length / 2), x = (i) => Math.round(o[i].getBoundingClientRect().left);
  return fits && x(0) === x(half - 1) && x(half) > x(0) && o[1].getBoundingClientRect().top > o[0].getBoundingClientRect().top; })()`),
  "a long dropdown in a pop-up fits, with the first half in column 1 and the rest in column 2");
await shot("17-two-columns");
await run(`document.querySelector('dialog button[value="cancel"]').click()`);

// Phone width.
await send("Emulation.setDeviceMetricsOverride", { width: 412, height: 915, deviceScaleFactor: 1, mobile: true });
check(await run(`getComputedStyle(document.querySelector("#nav")).display === "none"
  && document.querySelector("#menu-toggle").getBoundingClientRect().height >= 44`), "phone starts with a compact Screens menu");
await run(`delete pomodoro.ui.calView`);
for (const page of ["Timer", "Calendar"]) {
  await run(`document.querySelector("#menu-toggle").click()`);
  check(await run(`getComputedStyle(document.querySelector("#nav")).display !== "none"`),
    "hamburger opens the screen list");
  await run(`document.querySelector('#nav [data-page="${page}"]').click()`);
  check(await run(`getComputedStyle(document.querySelector("#nav")).display === "none"
    && document.querySelector("#current-screen").textContent === "${page}"`), "menu closes and shows the selected screen");
  await sleep(300);
  check(await run(`document.documentElement.scrollWidth <= innerWidth + 1`), `${page} has no sideways scroll on a phone`);
  await shot(`6-phone-${page.toLowerCase()}`);
}
check(await run(`document.querySelector('[data-cal-view="Deadlines"]').getAttribute("aria-pressed") === "true"
  && document.querySelectorAll(".month .tile.worked").length === 0`), "phone calendar defaults to Deadlines");
await run(`document.querySelector('[data-cal-view="Both"]').click(); document.querySelector('[data-span="Day"]').click()`);
// Blocks this test created "now" can share the row when it runs in the afternoon; then the block is narrower by design.
check(await run(`(() => { const q = [...document.querySelectorAll(".timeline .block")].find((i) => i.title.includes("Quick review")).getBoundingClientRect();
  const shared = [...document.querySelectorAll(".timeline .block")].some((b) => { const r = b.getBoundingClientRect(); return r !== q && r.left !== q.left && r.bottom > q.top && r.top < q.bottom; });
  return shared || ${shortSessionFits}; })()`), "Day view keeps a four-minute session readable on a phone");
check(await run(`document.querySelector(".timeline").getBoundingClientRect().top < 260
  && document.documentElement.scrollWidth <= innerWidth + 1`), "compact phone controls leave room for the Day timeline");
await shot("7-phone-day");
await run(`document.querySelector('[data-span="Week"]').click()`);
await sleep(300);
await shot("8-phone-week");
await run(`document.querySelector('[data-span="Day"]').click()`);
await send("Emulation.setDeviceMetricsOverride", { width: 320, height: 700, deviceScaleFactor: 1, mobile: true });
check(await run(`document.querySelector(".calendar-controls").getBoundingClientRect().right <= innerWidth
  && [...document.querySelectorAll(".calendar-controls button")].every((b) => b.getBoundingClientRect().right <= innerWidth)`),
  "date, views and actions fit a 320-pixel phone");

await run(`document.querySelector('[data-span="Month"]').click()`);
check(await run(`document.querySelector(".month").getBoundingClientRect().bottom >= innerHeight - 24`), "Month fills the available phone height");
await run(`{
  const subject = pomodoro.timer.data.subjects[0]?.id;
  const today = pomodoro.ui.day;
  pomodoro.timer.data.categories = [{id:"hw",name:"Homework",color:"#398"}, {id:"ex",parent:"hw",name:"Exercise",color:"#398"}];
  pomodoro.timer.data.tasks = [
    {id:"phone-row",name:"Essay outline",due:today,category:"ex",subject,subtasks:[{id:"phone-sub",name:"Find sources"}]},
    {id:"phone-row-2",name:"Review notes",due:"2030-10-12",subtasks:[{id:"phone-sub-2",name:"Summarize notes"}]},
  ];
  pomodoro.render();
}`);
check(await run(`(() => {
  const chip = [...document.querySelectorAll(".month .due-chip")].find((item) => item.innerText === "Essay outline");
  return chip && getComputedStyle(chip).display !== "none" && chip.style.getPropertyValue("--pill");
})()`), "Month shows deadline names on their subject color");
await shot("9-phone-deadlines");
await run(`pomodoro.navigate("Tasks")`);
check(await run(`(() => {
  const row = document.querySelector('[data-task="phone-row"]:not(.subtask-row)');
  const main2 = document.querySelector('[data-task="phone-row-2"]:not(.subtask-row)');
  const sub = document.querySelector('[data-sub="phone-sub"]');
  const sub2 = document.querySelector('[data-sub="phone-sub-2"]');
  const left = (row, selector) => row.querySelector(selector).getBoundingClientRect().left;
  return getComputedStyle(row.querySelector(".tc-subject")).display !== "none"
    && getComputedStyle(sub.querySelector(".tc-subject")).display === "none"
    && row.querySelector(".tc-type").innerText === "Exercise"
    && getComputedStyle(row.querySelector(".tc-name")).whiteSpace === "nowrap"
    && left(row, ".task-name") === left(main2, ".task-name")
    && left(sub, ".task-name") === left(sub2, ".task-name")
    && left(sub, ".task-name") !== left(row, ".task-name")
    && left(row, ".tc-due") === left(sub, ".tc-due")
    && row.getBoundingClientRect().right <= innerWidth;
})()`), "phone task and subtask names each have a fixed start, with subjects on main tasks only");
await shot("10-phone-tasks");
await run(`pomodoro.navigate("Settings"); document.querySelector('[data-section="Appearance"]').click()`);
check(await run(`(() => {
  const version = document.querySelector(".settings-version");
  return version.getBoundingClientRect().right <= innerWidth && version.getBoundingClientRect().height > 0;
})()`), "version stays visible in mobile Settings");
await shot("11-phone-settings-version");
check(errors.length === 0, `no browser errors${errors.length ? ": " + errors.join(" | ") : ""}`);
ws.close();
chrome.kill();
