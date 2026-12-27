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
  Object.assign(env.timer.settings, { earned_breaks: true, auto_focus: true });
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
  assert.equal(env.timer.state.phase, "idle");
  assert.equal(env.timer.data.credit, 10);
  assert.equal(env.timer.data.sessions[0].breaks.length, 1);
});

test("END FOCUS starts the earned short break when auto break is on", () => {
  const env = setup();
  Object.assign(env.timer.settings, { earned_breaks: true, auto_break: true, auto_focus: true });
  env.timer.command("START FOCUS", { task: "Essay" });
  env.advance(25 * 60);
  assert.ok(env.timer.command("END FOCUS"));
  assert.deepEqual([env.timer.state.phase, env.timer.state.kind], ["running", "short"]);
  assert.equal(env.timer.remaining(), 300);
  env.advance(301);
  assert.deepEqual([env.timer.state.phase, env.timer.state.kind], ["running", "focus"]);
  env.timer.settings.auto_break = false;
  env.advance(60);
  env.timer.command("END FOCUS");
  assert.equal(env.timer.state.phase, "idle");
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
    ["00:00", "59:59", "1h 00:00", "1h 01:00", "12h 03:04"]);
});

test("a title entered during a break applies to the next automatically started focus", () => {
  const env = setup();
  Object.assign(env.timer.settings, { auto_break: true, auto_focus: true });
  env.timer.setFocusDetails({ task: "Reading" });
  env.timer.command("START FOCUS");
  env.advance(25 * 60);
  env.timer.command("END FOCUS");
  env.timer.setFocusDetails({ task: "Homework", category: "0" });
  env.advance(300);
  assert.equal(env.timer.state.kind, "focus");
  assert.equal(env.timer.state.details.task, "Homework");
  assert.equal(env.timer.data.sessions[0].task, "Reading");
});

test("fixed timer completes once and warns once", () => {
  const env = setup();
  Object.assign(env.timer.settings, { earned_breaks: false, focus: 60, warning: 10, auto_break: false });
  env.timer.command("START FOCUS", { task: "Draft" });
  env.advance(51);
  env.advance(1);
  assert.deepEqual(env.alerts.map((a) => a[0]), ["Focus ends in 9 seconds"]);
  env.advance(10);
  assert.equal(env.alerts.at(-1)[0], "Focus complete");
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

test("day runs 07:00 to 07:00 with focus, pause and break blocks", () => {
  const day = "2026-12-21";
  const [begin, finish] = dayWindow(day);
  assert.equal(new Date(begin * 1000).getHours(), 7);
  assert.equal(finish - begin, 86400);
  const start = begin - 600;
  const row = { start, end: start + 3000, pauses: [[start + 1200, start + 1500]], breaks: [[start + 3000, start + 3300]] };
  const late = { start: finish - 300, end: finish + 300, pauses: [] };
  const blocks = dayBlocks([row, late], day).map((b) => [b.kind, b.start - begin, b.end - begin]);
  assert.deepEqual(blocks, [["focus", 0, 600], ["pause", 600, 900], ["focus", 900, 2400],
    ["break", 2400, 2700], ["focus", 86100, 86400]]);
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

test("weekday plans repeat Monday to Friday", () => {
  const data = { sessions: [], plans: [{ id: "p", when: "2026-12-21 09:00", repeat: "Weekdays", duration: 1200 }] };
  const days = occurrences(data, "2026-12-21", addDays("2026-12-21", 6)).map((p) => isoDate(new Date(p.start * 1000)));
  assert.deepEqual(days, ["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25"]);
});
