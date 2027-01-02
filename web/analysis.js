// Calendar and descriptive statistics. Days are local "YYYY-MM-DD" strings.

export const DAY_START = 7;

const pad = (n) => String(n).padStart(2, "0");

export function isoDate(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function parseDay(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
}

export function addDays(iso, days) {
  const date = parseDay(iso);
  date.setDate(date.getDate() + days);
  return isoDate(date);
}

export function today() {
  return isoDate(new Date());
}

export function localDay(timestamp) {
  return isoDate(new Date(timestamp * 1000));
}

export function weekStart(iso) {
  const date = parseDay(iso);
  return addDays(iso, -((date.getDay() + 6) % 7));
}

export function daysBetween(first, last) {
  return Math.round((parseDay(last) - parseDay(first)) / 86400000);
}

function interruptions(row) {
  // Pauses and the breaks taken inside the session, in time order.
  return [...row.pauses.map(([a, b]) => ["pause", a, b ?? row.end]),
    ...(row.breaks ?? []).filter(([a, b]) => a < row.end && b - a >= 60).map(([a, b]) => ["break", a, Math.min(b, row.end)])]
    .sort((x, y) => x[1] - y[1]);
}

function focusPieces(row) {
  const pieces = [];
  let cursor = row.start;
  for (const [, start, end] of interruptions(row)) {
    if (start > cursor) pieces.push([cursor, start]);
    cursor = Math.max(cursor, end);
  }
  if (row.end > cursor) pieces.push([cursor, row.end]);
  return pieces;
}

export function partsOf(row) {
  // The tasks inside one work block (SWITCH TASK), each with the work time spent on it.
  if (!(row.parts?.length > 1)) return [];
  const pieces = focusPieces(row);
  const measured = pieces.reduce((sum, [a, b]) => sum + b - a, 0) || 1;
  return row.parts.map((part, i) => {
    const from = Math.max(part.at, row.start);
    const to = i + 1 < row.parts.length ? row.parts[i + 1].at : row.end;
    const work = pieces.reduce((sum, [a, b]) => sum + Math.max(0, Math.min(b, to) - Math.max(a, from)), 0);
    return { ...part, from, to, work: work * (row.actual / measured) };
  });
}

export function dailyTotals(sessions) {
  const result = {};
  for (const row of sessions) {
    // Focus pieces split active time across local midnight.
    const pieces = focusPieces(row);
    const measured = pieces.reduce((sum, [a, b]) => sum + Math.max(0, b - a), 0);
    if (!measured) {
      const day = localDay(row.start);
      result[day] = (result[day] ?? 0) + row.actual;
      continue;
    }
    for (let [start, end] of pieces) {
      while (start < end) {
        const day = localDay(start);
        const midnight = parseDay(addDays(day, 1)).getTime() / 1000;
        const segmentEnd = Math.min(midnight, end);
        result[day] = (result[day] ?? 0) + (segmentEnd - start) * row.actual / measured;
        start = segmentEnd;
      }
    }
  }
  return result;
}

export function dayWindow(iso, startHour = DAY_START) {
  // A calendar day is midnight to midnight; work that starts after midnight belongs to the next date.
  const begin = parseDay(iso);
  const finish = parseDay(addDays(iso, 1));
  return [begin.getTime() / 1000, finish.getTime() / 1000];
}

export function dayBlocks(sessions, iso) {
  // Focus, pause and break intervals inside one day window, clipped to its edges.
  const [begin, finish] = dayWindow(iso);
  const blocks = [];
  for (const row of sessions) {
    const pieces = [...focusPieces(row).map(([a, b]) => ["focus", a, b]), ...row.pauses.map(([a, b]) => ["pause", a, b ?? row.end]),
      ...(row.breaks ?? []).filter(([a, b]) => b - a >= 60).map(([a, b]) => ["break", a, b])];
    for (let [kind, start, end] of pieces) {
      start = Math.max(start, begin);
      end = Math.min(end, finish);
      if (end > start) blocks.push({ kind, start, end, row });
    }
  }
  return blocks.sort((a, b) => a.start - b.start);
}

export function planDays(plan, originWeekday) {
  // The weekdays a plan repeats on, Monday = 0. Older "Weekly" plans repeat on their first day.
  return { Daily: [0, 1, 2, 3, 4, 5, 6], Weekdays: [0, 1, 2, 3, 4], Weekends: [5, 6], Weekly: [originWeekday],
    Days: plan.days ?? [] }[plan.repeat] ?? [];
}

function repeatsOn(plan, delta, weekday) {
  if (plan.repeat === "Once") return delta === 0;
  if (plan.repeat === "Every 2 days") return delta % 2 === 0;
  const originWeekday = ((weekday - delta) % 7 + 7) % 7;
  return planDays(plan, originWeekday).includes(weekday);
}

export function occurrences(data, first, last) {
  const done = new Set(data.sessions.filter((r) => r.plan && r.status === "completed").map((r) => r.plan));
  const result = [];
  for (const plan of data.plans) {
    const [day0, time = "09:00"] = plan.when.split(" ");
    const [hh, mm] = time.split(":").map(Number);
    const span = daysBetween(first, last);
    for (let offset = 0; offset <= span; offset++) {
      const day = addDays(first, offset);
      const delta = daysBetween(day0, day);
      if (delta < 0) continue;
      const weekday = (parseDay(day).getDay() + 6) % 7;
      if (!repeatsOn(plan, delta, weekday)) continue;
      // Single days removed from a series, and a series cut short.
      if (plan.skip?.includes(day) || (plan.until && day > plan.until)) continue;
      const start = parseDay(day);
      start.setHours(hh, mm);
      const key = `${plan.id}/${day}`;
      result.push({ ...plan, key, start: start.getTime() / 1000, done: done.has(key) });
    }
  }
  return result;
}

export function goalOn(settings, day) {
  // The daily goal that applied on a day: a change counts from the day it was made, earlier days keep their goal.
  const history = settings.daily_history ?? [];
  let minutes = history.length ? history[0][1] : settings.daily;
  for (const [from, value] of history) if (from <= day) minutes = value;
  return minutes * 60;
}

export function streaks(totals, rests, goal, todayIso) {
  // goal is seconds, or a function giving each day's goal in seconds.
  const rested = new Set(rests);
  const tracked = Object.keys(totals).sort();
  if (!tracked.length) return [0, 0];
  let current = 0;
  let longest = 0;
  for (let day = tracked[0]; day <= todayIso; day = addDays(day, 1)) {
    if (rested.has(day)) continue;
    if ((totals[day] ?? 0) >= (typeof goal === "function" ? goal(day) : goal)) {
      current += 1;
      longest = Math.max(longest, current);
    } else if (day < todayIso) {
      current = 0;
    }
  }
  return [current, longest];
}

export function ranked(rows, key, minimum = 3) {
  const groups = new Map();
  for (const row of rows) {
    if (row.quality === null || row.quality === undefined) continue;
    const label = key(row);
    groups.set(label, [...(groups.get(label) ?? []), row.quality]);
  }
  return [...groups].filter(([, values]) => values.length >= minimum)
    .map(([label, values]) => [label, values.reduce((a, b) => a + b, 0) / values.length, values.length])
    .sort((a, b) => b[1] - a[1] || b[2] - a[2] || String(a[0]).localeCompare(String(b[0])));
}

export function focusText(seconds) {
  const minutes = Math.round(seconds / 60);
  if (seconds > 0 && seconds < 30) return `${Math.round(seconds)} sec`;
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)}h ${pad(minutes % 60)}m`;
}

export function clock(seconds) {
  seconds = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const time = `${pad(minutes % 60)}:${pad(seconds % 60)}`;
  return hours ? `${pad(hours)}:${time}` : time;
}

export function hhmm(timestamp) {
  const d = new Date(timestamp * 1000);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fullDate(iso) {
  // Visible full dates are DD/MM/YYYY (Yaron's choice for this app).
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}
