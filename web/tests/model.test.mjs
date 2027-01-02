import assert from "node:assert/strict";
import test from "node:test";

import { addDays, clock, dailyTotals, dayBlocks, dayWindow, isoDate, occurrences, streaks } from "../analysis.js";
import { normalize, Timer } from "../model.js";

function setup(raw = {}) {
  let saved = raw;
  const store = { load: () => saved, save: (data) => { saved = structuredClone(data); } };
  const env = { now: 1_800_000_000, alerts: [], sounds: [] };
  const make = () => new Timer(store, {
    clock: () => env.now,
    notify: (message, config) => env.alerts.push([message, config.silent]),
    sound: (event) => env.sounds.push(event),
  });
  env.timer = make();
  env.advance = (seconds) => { env.now += seconds; env.timer.tick(); };
  env.reopen = () => { env.timer = make(); };
  return env;
}

test("stopwatch earns breaks and spends only the time used", () => {
  const env = setup();
  env.timer.command("START FOCUS", { task: "Reading" });
  env.advance(15);
  assert.equal(env.timer.elapsed(), 15);
  assert.deepEqual([env.timer.earnedSeconds("short"), env.timer.earnedSeconds("long")], [3, 5]);
  env.timer.command("PAUSE");
  env.advance(20);
  env.reopen();
  assert.equal(env.timer.elapsed(), 15);
  assert.ok(env.timer.command("TAKE SHORT BREAK"));
  assert.equal(env.timer.remaining(), 3);
  env.advance(1);
  env.timer.command("END BREAK");
  assert.deepEqual([env.timer.state.phase, env.timer.state.kind], ["running", "focus"]);
  // Even a one-second break is a break: it is spent and does not count as work.
  assert.equal(env.timer.data.credit, 10);
  env.timer.command("END FOCUS");
  assert.equal(env.timer.data.sessions[0].breaks.length, 1);
  assert.equal(env.timer.data.sessions[0].actual, 15);
});

test("a break that runs out returns to the same focus; only END FOCUS ends it", () => {
  const env = setup();
  env.timer.command("START FOCUS", { task: "Essay" });
  env.advance(25 * 60);
  assert.ok(env.timer.command("TAKE SHORT BREAK"));
  assert.equal(env.timer.state.phase, "break");
  assert.equal(env.timer.remaining(), 300);
  const breakStart = env.now;
  env.advance(300);
  assert.equal(env.timer.state.phase, "break");
  assert.equal(env.alerts.at(-1)[0], "Short break time is up.");
  env.timer.command("END BREAK");
  assert.deepEqual([env.timer.state.phase, env.timer.state.kind], ["running", "focus"]);
  assert.equal(env.timer.data.sessions.length, 0);
  env.advance(1);
  env.timer.setFocusDetails({ subject: "math" });
  env.advance(600);
  assert.equal(env.timer.elapsed(), 25 * 60 + 601);
  assert.ok(env.timer.command("END FOCUS"));
  const [row] = env.timer.data.sessions;
  assert.equal(env.timer.data.sessions.length, 1);
  assert.deepEqual(row.breaks, [[breakStart, breakStart + 300]]);
  assert.equal(row.subject, "math");
  assert.equal(env.timer.state.phase, "idle");
});

test("leftover break time is kept for an hour, or cleared on request", () => {
  const env = setup();
  env.timer.command("START FOCUS");
  env.advance(25 * 60);
  env.timer.command("END FOCUS");
  assert.equal(env.timer.earnedSeconds("short"), 300);
  env.advance(30 * 60);
  env.timer.command("START FOCUS");
  assert.equal(env.timer.earnedSeconds("short"), 300);
  env.timer.command("END FOCUS");
  env.advance(2 * 3600);
  env.timer.command("START FOCUS");
  assert.equal(env.timer.earnedSeconds("short"), 0);
  env.advance(25 * 60);
  env.timer.command("END FOCUS");
  env.timer.keepBreakTime(false);
  assert.equal(env.timer.earnedSeconds("short"), 0);
});

test("a break keeps running past its end as overtime that must be worked back", () => {
  const env = setup();
  env.timer.command("START FOCUS");
  env.advance(25 * 60);
  env.timer.command("TAKE SHORT BREAK");
  env.advance(400);
  assert.equal(env.timer.state.phase, "break");
  assert.equal(env.timer.remaining(), -100);
  assert.equal(env.timer.elapsed(), 25 * 60);
  env.timer.command("END BREAK");
  assert.equal(env.timer.earnedSeconds("short"), 0);
  env.advance(500);
  assert.equal(env.timer.earnedSeconds("short"), 0);
  env.advance(500);
  assert.equal(env.timer.earnedSeconds("short"), 100);
});

test("editing a running focus title persists it without losing its scheduled block", () => {
  const env = setup();
  env.timer.command("START FOCUS", { plan: "scheduled-block", duration: 1500 });
  env.advance(60);
  env.timer.setFocusDetails({ task: "  Important work  ", subject: "algebra", category: "0" });
  env.reopen();
  assert.equal(env.timer.state.details.task, "Important work");
  env.timer.command("END FOCUS");
  assert.deepEqual(env.timer.data.sessions.map(({ task, subject, category, plan, actual }) => [task, subject, category, plan, actual]),
    [["Important work", "algebra", "0", "scheduled-block", 60]]);
});

test("legacy fixed mode becomes an earned-break stopwatch, including already running focus", () => {
  const env = setup();
  Object.assign(env.timer.settings, { earned_breaks: false, focus: 60 });
  env.timer.command("START FOCUS", { task: "Keep going" });
  env.advance(30);
  env.reopen();
  env.advance(90);
  assert.equal(env.timer.settings.earned_breaks, true);
  assert.equal(env.timer.state.phase, "running");
  assert.equal(env.timer.elapsed(), 120);
  assert.equal(env.timer.earnedSeconds("short"), 24);
  assert.equal(env.timer.data.sessions.length, 0);
});

test("the stopwatch adds hours only after reaching an hour", () => {
  assert.deepEqual([0, 3599, 3600, 3660, 43200 + 184].map(clock),
    ["00:00", "59:59", "01:00:00", "01:01:00", "12:03:04"]);
});

test("fixed timer completes once and warns once", () => {
  const env = setup();
  Object.assign(env.timer.settings, { earned_breaks: false, focus: 60, warning: 10, auto_break: false });
  env.timer.command("START FOCUS", { task: "Draft" });
  env.advance(51);
  env.advance(1);
  assert.deepEqual(env.alerts.map((a) => a[0]), ["Work ends in 9 seconds"]);
  env.advance(10);
  assert.equal(env.alerts.at(-1)[0], "Work complete");
  assert.equal(env.timer.state.phase, "ready");
  assert.equal(env.timer.data.sessions.length, 1);
});

test("desktop data loads and old ratios become minute pairs", () => {
  const data = normalize({ settings: { short_ratio: 6, long_ratio: 3, sound: "Bell" } });
  const s = data.settings;
  assert.deepEqual([s.short_work, s.short_earn, s.long_work, s.long_earn], [30, 5, 30, 10]);
  assert.equal(s.end_sound, "Bell");
  assert.ok(!("short_ratio" in s));
});

test("a day runs midnight to midnight; work after midnight belongs to the next date", () => {
  const day = "2026-12-21";
  const [begin, finish] = dayWindow(day);
  assert.equal(new Date(begin * 1000).getHours(), 0);
  assert.equal(finish - begin, 24 * 3600);
  const start = begin - 600;
  const row = { start, end: start + 3000, pauses: [[start + 1200, start + 1500]], breaks: [[start + 3000, start + 3300]] };
  const late = { start: finish - 300, end: finish + 300, pauses: [] };
  const blocks = dayBlocks([row, late], day).map((b) => [b.kind, b.start - begin, b.end - begin]);
  assert.deepEqual(blocks, [["focus", 0, 600], ["pause", 600, 900], ["focus", 900, 2400],
    ["break", 2400, 2700], ["focus", 86100, 86400]]);
  // Work from 00:11 to 02:11 on the 22nd shows only on the 22nd.
  const night = { start: begin + 86400 + 660, end: begin + 86400 + 660 + 7200, pauses: [] };
  assert.equal(dayBlocks([night], "2026-12-21").length, 0);
  assert.equal(dayBlocks([night], "2026-12-22").length, 1);
});

test("streak counts goal days, skips rest days and waits for today", () => {
  const today = "2026-12-20";
  const totals = { "2026-12-16": 1800, "2026-12-17": 1800, "2026-12-19": 1800, "2026-12-20": 100 };
  assert.deepEqual(streaks(totals, ["2026-12-18"], 1800, today), [3, 3]);
  assert.deepEqual(streaks(totals, [], 1800, today), [1, 2]);
});

test("daily totals split a session at midnight", () => {
  const midnight = new Date(2026, 11, 21).getTime() / 1000;
  const totals = dailyTotals([{ start: midnight - 600, end: midnight + 600, actual: 1200, pauses: [] }]);
  assert.deepEqual(totals, { "2026-12-20": 600, "2026-12-21": 600 });
});

test("breaks inside a session are not counted as focus", () => {
  const day = "2026-12-21";
  const [begin] = dayWindow(day);
  const row = { start: begin + 3600, end: begin + 7200, actual: 3000, pauses: [], breaks: [[begin + 4800, begin + 5400]] };
  assert.deepEqual(dayBlocks([row], day).map((b) => [b.kind, b.start - begin, b.end - begin]),
    [["focus", 3600, 4800], ["break", 4800, 5400], ["focus", 5400, 7200]]);
});

test("plans repeat on weekends, every 2 days or picked days", () => {
  const plan = (repeat, days) => ({ sessions: [], plans: [{ id: "p", when: "2026-12-21 09:00", repeat, days, duration: 3600 }] });
  const dates = (data) => occurrences(data, "2026-12-21", addDays("2026-12-21", 6)).map((p) => isoDate(new Date(p.start * 1000)).slice(8));
  assert.deepEqual(dates(plan("Weekends")), ["26", "27"]);
  assert.deepEqual(dates(plan("Every 2 days")), ["21", "23", "25", "27"]);
  assert.deepEqual(dates(plan("Days", [1, 3])), ["22", "24"]);
  assert.deepEqual(dates(plan("Weekly")), ["21"]);
});

test("a repeating plan can drop single days or stop after a day", () => {
  const data = { sessions: [], plans: [{ id: "p", when: "2026-12-21 09:00", repeat: "Daily", duration: 3600,
    skip: ["2026-12-23"], until: "2026-12-25" }] };
  const days = occurrences(data, "2026-12-21", addDays("2026-12-21", 6)).map((p) => isoDate(new Date(p.start * 1000)).slice(8));
  assert.deepEqual(days, ["21", "22", "24", "25"]);
});

test("short breaks never reduce the long break, which unlocks after the set work time", () => {
  const env = setup();
  env.timer.settings.long_after = 60;
  env.timer.command("START FOCUS");
  env.advance(30 * 60);
  assert.deepEqual(env.timer.actions(), ["PAUSE", "END FOCUS", "TAKE SHORT BREAK", "SWITCH TASK"]);
  const longBefore = env.timer.earnedSeconds("long");
  env.timer.command("TAKE SHORT BREAK");
  env.advance(120);
  env.timer.command("END BREAK");
  assert.equal(env.timer.earnedSeconds("long"), longBefore);
  assert.equal(env.timer.earnedSeconds("short"), 360 - 120);
  env.advance(30 * 60);
  assert.ok(env.timer.actions().includes("TAKE LONG BREAK"));
  assert.ok(env.timer.command("TAKE LONG BREAK"));
  assert.equal(env.timer.remaining(), 1200);
  assert.equal(env.timer.data.credit, 0);
});

test("an ended work block can be continued, counting the gap as work or as a pause", () => {
  for (const countGap of [true, false]) {
    const env = setup();
    env.timer.command("START FOCUS", { task: "Essay" });
    env.advance(600);
    env.timer.command("END FOCUS");
    env.advance(300);
    assert.deepEqual(env.timer.actions(), ["START FOCUS", "CONTINUE LAST"]);
    assert.ok(env.timer.continueLast(countGap));
    assert.equal(env.timer.data.sessions.length, 0);
    assert.equal(env.timer.state.details.task, "Essay");
    assert.equal(env.timer.elapsed(), countGap ? 900 : 600);
    env.advance(60);
    env.timer.command("END FOCUS");
    assert.equal(env.timer.data.sessions[0].actual, countGap ? 960 : 660);
    assert.equal(env.timer.earnedSeconds("short"), Math.floor((countGap ? 960 : 660) / 5));
  }
});

test("continuing folds in a work block started by mistake", () => {
  const env = setup();
  env.timer.command("START FOCUS", { task: "Essay" });
  env.advance(600);
  env.timer.command("END FOCUS");
  env.advance(60);
  env.timer.command("START FOCUS", { task: "Oops" });
  env.advance(120);
  assert.equal(env.timer.lastSession().task, "Essay");
  assert.ok(env.timer.continueLast(true));
  assert.equal(env.timer.data.sessions.length, 0);
  assert.equal(env.timer.state.details.task, "Essay");
  assert.equal(env.timer.elapsed(), 780);
});

test("a short break still stops the work clock, and the balance after it is what showed when it ended", () => {
  const env = setup();
  env.timer.command("START FOCUS");
  env.advance(600);
  env.timer.command("TAKE SHORT BREAK");
  env.advance(30);
  const shown = env.timer.balanceSeconds("short");
  env.timer.command("END BREAK");
  assert.equal(env.timer.elapsed(), 600);
  assert.equal(env.timer.balanceSeconds("short"), shown);
  assert.equal(shown, 120 - 30);
  env.timer.command("END FOCUS");
  assert.equal(env.timer.data.sessions[0].breaks.length, 1);
});

test("after any break, the break time shown when it ends is the break time you go back to work with", () => {
  // Random work, pauses and breaks of every length, short and long, with and without overtime.
  let seed = 7;
  const rand = (a, b) => { seed = (seed * 1103515245 + 12345) % 2147483648; return a + (seed % (b - a)); };
  for (let run = 0; run < 400; run++) {
    const env = setup();
    env.timer.command("START FOCUS");
    for (let step = 0; step < 6; step++) {
      env.advance(rand(30, 1800));
      if (rand(0, 3) === 0) { env.timer.command("PAUSE"); env.advance(rand(5, 600)); env.timer.command("RESUME"); }
      const kind = rand(0, 2) ? "short" : "long";
      if (!env.timer.command(`TAKE ${kind.toUpperCase()} BREAK`)) continue;
      const before = env.timer.balanceSeconds(kind);
      const planned = env.timer.remaining();
      const work = env.timer.elapsed();
      env.advance(rand(1, Math.floor(planned * 2) + 120));
      const shown = env.timer.balanceSeconds(kind);
      const over = Math.max(0, -shown);
      env.timer.command("END BREAK");
      if (kind === "long" && over > 0) {
        // After a long break that ran over, the wait for the next one is the usual wait plus the overtime.
        assert.ok(Math.abs(env.timer.longWorkLeft() - (env.timer.settings.long_after * 60 + over)) <= 1, `run ${run}: long wait ${env.timer.longWorkLeft()}`);
        continue;
      }
      assert.ok(Math.abs(env.timer.balanceSeconds(kind) - shown) <= 1, `run ${run}: ${shown} shown, ${env.timer.balanceSeconds(kind)} after`);
      assert.ok(env.timer.balanceSeconds(kind) <= before, `run ${run}: more break time after the break than before`);
      assert.equal(env.timer.elapsed(), work);
    }
  }
});

test("the break balance goes negative after overtime", () => {
  const env = setup();
  env.timer.command("START FOCUS");
  env.advance(25 * 60);
  env.timer.command("TAKE SHORT BREAK");
  env.advance(400);
  env.timer.command("END BREAK");
  assert.equal(env.timer.balanceSeconds("short"), -100);
  assert.equal(env.timer.earnedSeconds("short"), 0);
});

test("a Notion export becomes tasks with subject, types, due date, notes and done", async () => {
  const { notionTasks, sortTasks } = await import("../tasks.js");
  const csv = 'Name,Subject,Type,Due,Notes,Done\n"Lab Report",Physics - HL/SL,Summative,"December 15, 2026",,Yes\n'
    + '"Go over notes, update",History - HL,"Catch-up, Homework","January 1, 2027","Line one",No\n';
  const tasks = notionTasks(csv);
  assert.deepEqual(tasks.map((t) => [t.name, t.subject, t.types.join("|"), t.due, t.done]),
    [["Lab Report", "Physics - HL/SL", "Summative", "2026-12-15", true], ["Go over notes, update", "History - HL", "Catch-up|Homework", "2027-01-01", false]]);
  const rank = { s: 0, h: 2 };
  const sorted = sortTasks([{ name: "B", due: "2027-01-04", category: "h" }, { name: "A", due: "2027-01-04", category: "s" },
    { name: "C", due: "2027-01-02", category: "h" }], (c) => rank[c]);
  assert.deepEqual(sorted.map((t) => t.name), ["C", "A", "B"]);
});

test("SWITCH TASK keeps the clock running and records each task's work time", async () => {
  const { partsOf } = await import("../analysis.js");
  const env = setup();
  env.timer.command("START FOCUS", { task: "Essay", subject: "eng" });
  env.advance(40 * 60);
  assert.ok(env.timer.switchTask({ task: "Reading notes", subject: "hist" }));
  env.advance(20 * 60);
  assert.equal(env.timer.elapsed(), 3600);
  env.timer.command("END FOCUS");
  const [row] = env.timer.data.sessions;
  assert.equal(env.timer.data.sessions.length, 1);
  assert.equal(row.task, "Essay");
  assert.deepEqual(partsOf(row).map((p) => [p.task, Math.round(p.work / 60)]), [["Essay", 40], ["Reading notes", 20]]);
});

test("a switch can be taken back", () => {
  const env = setup();
  env.timer.command("START FOCUS", { task: "Essay" });
  env.advance(600);
  env.timer.switchTask({ task: "Oops" });
  env.advance(60);
  assert.ok(env.timer.undoSwitch());
  assert.equal(env.timer.state.details.task, "Essay");
  assert.equal(env.timer.state.parts, undefined);
  env.timer.command("END FOCUS");
  assert.equal(env.timer.data.sessions[0].parts, undefined);
  assert.equal(env.timer.data.sessions[0].actual, 660);
});

test("END WORK while owing break time resets every break balance to zero", () => {
  const env = setup();
  env.timer.command("START FOCUS");
  env.advance(90 * 60);
  env.timer.command("TAKE SHORT BREAK");
  env.advance(30 * 60);
  env.timer.command("END FOCUS");
  assert.deepEqual([env.timer.data.credit, env.timer.data.long_credit], [0, 0]);
  env.timer.command("START FOCUS");
  assert.deepEqual([env.timer.balanceSeconds("short"), env.timer.balanceSeconds("long")], [0, 0]);
});

test("weekday plans repeat Monday to Friday", () => {
  const data = { sessions: [], plans: [{ id: "p", when: "2026-12-21 09:00", repeat: "Weekdays", duration: 1200 }] };
  const days = occurrences(data, "2026-12-21", addDays("2026-12-21", 6)).map((p) => isoDate(new Date(p.start * 1000)));
  assert.deepEqual(days, ["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25"]);
});

test("due dates read Today, Tomorrow, Friday, Next Monday, then the full date", async () => {
  const { dueLabel } = await import("../tasks.js");
  // Wednesday 30.12.2026.
  const day = "2026-12-30";
  assert.deepEqual(["2026-12-30", "2026-12-31", "2027-01-02", "2027-01-04", "2027-01-10", "2026-12-29", "2026-12-28", "2026-12-22", "2027-01-12", "2026-12-01", ""]
    .map((d) => dueLabel(d, day)),
  ["Today", "Tomorrow", "Saturday", "Next Monday", "Next Sunday", "Yesterday", "Last Monday", "Last Tuesday", "January 12, 2027", "December 1, 2026", ""]);
});

test("the break balance counts down during a break, into overtime, and is kept afterwards", () => {
  const env = setup();
  env.timer.command("START FOCUS");
  env.advance(30 * 60);
  env.timer.command("TAKE SHORT BREAK");
  assert.equal(env.timer.balanceSeconds("short"), 6 * 60);
  env.advance(8 * 60);
  assert.equal(env.timer.balanceSeconds("short"), -2 * 60);
  env.timer.command("END BREAK");
  env.timer.command("PAUSE");
  env.reopen();
  env.timer.command("RESUME");
  assert.equal(env.timer.balanceSeconds("short"), -2 * 60);
  assert.deepEqual(env.timer.state.breaks.length, 1);
});

test("continuing a block brings back its break balance, even a debt that END WORK cleared", () => {
  const env = setup();
  env.timer.command("START FOCUS");
  env.advance(30 * 60);
  env.timer.command("TAKE SHORT BREAK");
  env.advance(8 * 60);
  env.timer.command("END BREAK");
  env.timer.command("END FOCUS");
  assert.equal(env.timer.balanceSeconds("short"), 0);
  env.timer.continueLast(false);
  assert.equal(env.timer.balanceSeconds("short"), -2 * 60);
});

test("a break that runs out stops the work clock, even when it was shorter than a minute", () => {
  const env = setup();
  env.timer.command("START FOCUS");
  env.advance(150);
  assert.equal(env.timer.balanceSeconds("short"), 30);
  env.timer.command("TAKE SHORT BREAK");
  env.advance(50);
  assert.equal(env.timer.balanceSeconds("short"), -20);
  env.timer.command("END BREAK");
  assert.equal(env.timer.elapsed(), 150);
  assert.equal(env.timer.balanceSeconds("short"), -20);
  assert.equal(env.timer.state.breaks.length, 1);
});

test("after overtime the balance is the overtime below zero, whatever was left before", () => {
  const env = setup({ credit: 3000, long_credit: 3000 });
  env.timer.command("START FOCUS");
  env.advance(600);
  env.timer.command("TAKE SHORT BREAK");
  const planned = env.timer.remaining();
  env.advance(planned + 90);
  env.timer.command("END BREAK");
  assert.equal(env.timer.balanceSeconds("short"), -90);
});

test("same due date: the category higher in the list first, then names in alphabetical order", async () => {
  const { sortTasks } = await import("../tasks.js");
  const rank = (id) => ["summative", "homework", "project"].indexOf(id);
  const t = (name, category, due = "2027-01-04") => ({ name, category, due });
  const order = sortTasks([t("Zebra", "project"), t("Lesson 10", "homework"), t("lesson 9", "homework"), t("Apple", "project"),
    t("Essay", "summative"), t("Early", "project", "2027-01-03")], rank).map((x) => x.name);
  assert.deepEqual(order, ["Early", "Essay", "lesson 9", "Lesson 10", "Apple", "Zebra"]);
});

test("a long break that runs 5 minutes over delays the next long break by exactly 5 minutes", () => {
  const env = setup();
  env.timer.command("START FOCUS");
  env.advance(90 * 60);
  assert.ok(env.timer.command("TAKE LONG BREAK"));
  env.advance(env.timer.remaining() + 300);
  env.timer.command("END BREAK");
  assert.equal(Math.round(env.timer.longWorkLeft()), env.timer.settings.long_after * 60 + 300);
});

test("raising the daily goal counts from that day; earlier streak days keep the goal they had", async () => {
  const { goalOn } = await import("../analysis.js");
  const settings = { daily: 60, daily_history: [["0000-00-00", 30], ["2027-01-05", 60]] };
  const totals = { "2027-01-02": 1800, "2027-01-03": 1900, "2027-01-04": 2000, "2027-01-05": 3600 };
  assert.equal(goalOn(settings, "2027-01-04"), 1800);
  assert.equal(goalOn(settings, "2027-01-05"), 3600);
  assert.deepEqual(streaks(totals, [], (d) => goalOn(settings, d), "2027-01-05"), [4, 4]);
  // With one goal for every day the old days would not count.
  assert.deepEqual(streaks(totals, [], 3600, "2027-01-05"), [1, 1]);
});
