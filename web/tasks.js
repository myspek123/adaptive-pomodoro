// Tasks: Notion CSV import, priority order and date groups.
import { addDays, daysBetween, isoDate, parseDay, weekStart } from "./analysis.js";

export const TYPE_ORDER = ["Summative", "Formative", "Homework", "Project", "Catch-up"];
export const TYPE_COLORS = { Summative: "#c98b78", Formative: "#8fae8b", Homework: "#7d9bbd", Project: "#a88b6e", "Catch-up": "#a68fba" };

export function parseCsv(text) {
  // RFC 4180 style: quoted fields may hold commas, quotes ("") and line breaks.
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  text = text.replace(/^﻿/, "");
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      if (row.some((f) => f.trim())) rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.trim())) rows.push(row);
  return rows;
}

function dueDate(text) {
  // Notion exports dates like "December 17, 2026" or "December 17, 2026 3:00 PM".
  const value = text.trim().replace(/\s*\(.*\)$/, "");
  if (!value) return "";
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const time = Date.parse(value.replace(/ \d{1,2}:\d{2}.*$/, ""));
  return Number.isNaN(time) ? "" : isoDate(new Date(time));
}

export function notionTasks(text) {
  // Read a Notion database export. Columns are found by name; the tick column is the one holding Yes/No.
  const [header, ...rows] = parseCsv(text);
  if (!header) throw new Error("The file is empty.");
  const names = header.map((h) => h.trim().toLowerCase());
  const find = (...options) => names.findIndex((n) => options.includes(n));
  const col = { name: find("name", "title", "task"), subject: find("subject", "class", "course"), type: find("type", "category", "kind"),
    due: find("due", "due date", "date", "deadline"), notes: find("notes", "note", "description") };
  if (col.name < 0) col.name = 0;
  let done = find("done", "complete", "completed", "status", "checkbox");
  if (done < 0) {
    done = names.findIndex((_, i) => rows.length && rows.every((r) => /^(yes|no|true|false|)$/i.test((r[i] ?? "").trim()))
      && rows.some((r) => /^(yes|true)$/i.test((r[i] ?? "").trim())));
  }
  const cell = (r, i) => (i >= 0 ? (r[i] ?? "").trim() : "");
  return rows.map((r) => ({
    name: cell(r, col.name),
    subject: cell(r, col.subject),
    types: cell(r, col.type).split(",").map((t) => t.trim()).filter(Boolean),
    due: dueDate(cell(r, col.due)),
    notes: cell(r, col.notes),
    done: done >= 0 && /^(yes|true|done|complete|completed)$/i.test(cell(r, done)),
  })).filter((t) => t.name);
}

export function sortTasks(tasks, rankOf) {
  // Closest due date first; on the same day, the type higher in the categories list comes first.
  return [...tasks].sort((a, b) => (a.due || "9999").localeCompare(b.due || "9999")
    || rankOf(a.category) - rankOf(b.category) || a.name.localeCompare(b.name, "en", { numeric: true, sensitivity: "base" }));
}

export function dueLabel(iso, todayIso) {
  // Near dates in words (Today, Friday, Next Monday); farther ones as "January 12, 2027".
  if (!iso) return "";
  const date = parseDay(iso);
  const weekday = date.toLocaleString("en-US", { weekday: "long" });
  const days = daysBetween(todayIso, iso);
  const week = daysBetween(weekStart(todayIso), weekStart(iso)) / 7;
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  if (days === -1) return "Yesterday";
  if (week === 0) return days > 0 ? weekday : `Last ${weekday}`;
  if (week === 1) return `Next ${weekday}`;
  if (week === -1) return `Last ${weekday}`;
  return longDate(iso);
}

export function longDate(iso) {
  // "January 12, 2027".
  return parseDay(iso).toLocaleString("en-US", { month: "long", day: "numeric", year: "numeric" });
}

export function taskGroups(tasks, todayIso, rankOf) {
  const week = addDays(weekStart(todayIso), 6);
  const next = addDays(week, 7);
  const groups = [["Overdue", (d) => d && d < todayIso], ["Today", (d) => d === todayIso], ["Tomorrow", (d) => d === addDays(todayIso, 1)],
    ["This week", (d) => d && d <= week], ["Next week", (d) => d && d <= next], ["Later", (d) => d], ["No due date", () => true]];
  const left = sortTasks(tasks, rankOf);
  return groups.map(([label, test]) => {
    const picked = left.filter((t) => test(t.due));
    picked.forEach((t) => left.splice(left.indexOf(t), 1));
    return { label, tasks: picked };
  }).filter((g) => g.tasks.length);
}
