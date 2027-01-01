import assert from "node:assert/strict";
import test from "node:test";

import { normalize } from "../model.js";
import { merge, restoreMine, stampAll, stampChanges, startTracking } from "../sync.js";

const base = () => normalize({ tasks: [{ id: "t1", name: "Essay", due: "2027-01-04", done: false }],
  sessions: [{ id: "s1", start: 100, end: 200, actual: 100, pauses: [], breaks: [] }] });
const copy = (d) => structuredClone(d);

function device(data) {
  // A device keeps its copy and the snapshot of what it last saved.
  const d = { data: copy(data) };
  d.snap = startTracking(d.data);
  d.save = (now) => { d.snap = stampChanges(d.data, d.snap, now); };
  return d;
}

test("different items changed on two devices are both kept", () => {
  const sheet = base();
  startTracking(sheet);
  const phone = device(sheet);
  const pc = device(sheet);
  phone.data.sessions.push({ id: "s2", start: 300, end: 400, actual: 100, pauses: [], breaks: [] });
  phone.save(1000);
  pc.data.tasks[0].done = true;
  pc.save(1001);
  const first = merge(phone.data, sheet).merged;
  const { merged, replaced } = merge(pc.data, first);
  assert.deepEqual(merged.sessions.map((s) => s.id), ["s1", "s2"]);
  assert.equal(merged.tasks[0].done, true);
  assert.equal(replaced.length, 0);
});

test("the same item changed on both: the later change wins and the replaced one is reported", () => {
  const sheet = base();
  startTracking(sheet);
  const phone = device(sheet);
  const pc = device(sheet);
  phone.data.tasks[0].name = "Essay draft";
  phone.save(1000);
  pc.data.tasks[0].name = "Essay final";
  pc.save(1005);
  const onSheet = merge(pc.data, sheet).merged;
  const { merged, replaced } = merge(phone.data, onSheet, 500);
  assert.equal(merged.tasks[0].name, "Essay final");
  assert.equal(replaced.length, 1);
  assert.equal(replaced[0].mine.name, "Essay draft");
  // Keep mine puts the phone's version back.
  restoreMine(merged, replaced, 2000);
  assert.equal(merged.tasks[0].name, "Essay draft");
});

test("a deletion is a change: a later delete removes the item, an earlier one loses to a later edit", () => {
  const sheet = base();
  startTracking(sheet);
  const pc = device(sheet);
  const phone = device(sheet);
  pc.data.tasks = [];
  pc.save(2000);
  phone.data.tasks[0].name = "Edited earlier";
  phone.save(1500);
  assert.equal(merge(phone.data, merge(pc.data, sheet).merged).merged.tasks.length, 0);
  phone.data.tasks[0].name = "Edited later";
  phone.save(2500);
  assert.equal(merge(phone.data, merge(pc.data, sheet).merged).merged.tasks[0].name, "Edited later");
});

test("a fresh device's starting data never overwrites the Sheet", () => {
  const sheet = base();
  startTracking(sheet);
  sheet.categories[0].name = "Homework (renamed)";
  sheet.settings.daily = 90;
  const fresh = device(normalize({}));
  const { merged } = merge(fresh.data, sheet);
  assert.equal(merged.categories[0].name, "Homework (renamed)");
  assert.equal(merged.settings.daily, 90);
  assert.equal(merged.tasks.length, 1);
});

test("a device's first upload keeps everything it had", () => {
  const old = device(base());
  const { merged } = merge(old.data, normalize({}));
  assert.equal(merged.tasks.length, 1);
  assert.equal(merged.sessions.length, 1);
});

test("screen-on and notification settings stay on each device; other settings sync", () => {
  const sheet = base();
  startTracking(sheet);
  const pc = device(sheet);
  pc.data.settings.keep_awake = false;
  pc.data.settings.daily = 45;
  pc.save(1000);
  const onSheet = merge(pc.data, sheet).merged;
  const phone = device(sheet);
  phone.data.settings.keep_awake = true;
  const { merged } = merge(phone.data, onSheet);
  assert.equal(merged.settings.daily, 45);
  assert.equal(merged.settings.keep_awake, true);
});

test("the order of categories syncs, and the running timer follows the latest button press", () => {
  const sheet = base();
  startTracking(sheet);
  const pc = device(sheet);
  pc.data.categories.reverse();
  pc.data.timer = { phase: "running", kind: "focus", start: 50 };
  pc.save(1000);
  const { merged } = merge(device(sheet).data, merge(pc.data, sheet).merged);
  assert.deepEqual(merged.categories.map((c) => c.id), sheet.categories.map((c) => c.id).reverse());
  assert.equal(merged.timer.phase, "running");
});

test("a restored backup becomes the newest version of everything", () => {
  const sheet = base();
  startTracking(sheet);
  sheet.meta.updated.tasks.t1 = 5000;
  const restored = copy(base());
  restored.tasks[0].name = "From backup";
  stampAll(restored, 6000);
  assert.equal(merge(restored, sheet).merged.tasks[0].name, "From backup");
});

test("a device joining for the first time does not double the same subjects, tasks or sessions", async () => {
  const { dedupeFirstSync } = await import("../sync.js");
  const sheet = normalize({ subjects: [{ id: "h1", name: "History - HL", color: "#aaa" }],
    tasks: [{ id: "a", name: "Paper 2", due: "2027-01-04", subject: "h1", done: false }],
    sessions: [{ id: "s1", start: 1000, end: 2000, actual: 1000, pauses: [], breaks: [], subject: "h1" }] });
  startTracking(sheet);
  const phone = normalize({ subjects: [{ id: "p1", name: "history - hl", color: "#bbb" }, { id: "p2", name: "Maths", color: "#ccc" }],
    tasks: [{ id: "b", name: "Paper 2", due: "2027-01-04", subject: "p1", done: false }, { id: "c", name: "Quiz", due: "", subject: "p2", done: false }],
    sessions: [{ id: "s9", start: 1010, end: 2000, actual: 990, pauses: [], breaks: [], subject: "p1" },
      { id: "s8", start: 5000, end: 6000, actual: 1000, pauses: [], breaks: [], subject: "p1" }] });
  startTracking(phone);
  const { removed } = dedupeFirstSync(phone, sheet);
  const { merged } = merge(phone, sheet);
  assert.equal(removed, 3);
  assert.deepEqual(merged.subjects.map((x) => x.name).sort(), ["History - HL", "Maths"]);
  assert.deepEqual(merged.tasks.map((t) => t.name).sort(), ["Paper 2", "Quiz"]);
  assert.deepEqual(merged.sessions.map((r) => r.id), ["s1", "s8"]);
  assert.equal(merged.sessions.find((r) => r.id === "s8").subject, "h1");
});
