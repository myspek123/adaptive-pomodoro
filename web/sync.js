// Google Sheet sync: change tracking per item, and the merge of two copies.
// The browser keeps a working copy; the Sheet holds the main copy. Every item remembers when it was
// last changed, so two devices merge item by item and the most recent change to each item wins.

export const LISTS = ["sessions", "tasks", "subjects", "categories", "plans"];
// Single items: compared and merged as a whole.
const STATE = ["timer", "credit", "long_credit", "credit_until", "ended_credit", "count", "focus_draft", "reminder_day", "presets"];
// Settings that belong to one device and are never synced.
export const DEVICE_SETTINGS = ["keep_awake", "notifications"];

function singles(data) {
  const settings = { ...(data.settings ?? {}) };
  DEVICE_SETTINGS.forEach((key) => delete settings[key]);
  return {
    settings,
    state: Object.fromEntries(STATE.filter((key) => key in data).map((key) => [key, data[key]])),
    order: { subjects: (data.subjects ?? []).map((s) => s.id), categories: (data.categories ?? []).map((c) => c.id) },
    rests: [...(data.rests ?? [])].sort(),
  };
}

export function itemsOf(data) {
  // { kind: { id: item } } for every list, plus the single items under the id "_".
  const result = {};
  for (const kind of LISTS) result[kind] = Object.fromEntries((data[kind] ?? []).map((item) => [item.id, item]));
  for (const [kind, value] of Object.entries(singles(data))) result[kind] = { _: value };
  return result;
}

function snapshot(data) {
  const out = {};
  for (const [kind, items] of Object.entries(itemsOf(data))) {
    out[kind] = Object.fromEntries(Object.entries(items).map(([id, item]) => [id, JSON.stringify(item)]));
  }
  return out;
}

export function startTracking(data) {
  // Called when data is loaded. Items never seen before count as changed at time 0, so a copy that was
  // edited anywhere else always wins over untouched starting data.
  data.meta ??= {};
  data.meta.updated ??= {};
  data.meta.deleted ??= {};
  for (const [kind, items] of Object.entries(itemsOf(data))) {
    data.meta.updated[kind] ??= {};
    data.meta.deleted[kind] ??= {};
    for (const id of Object.keys(items)) data.meta.updated[kind][id] ??= 0;
  }
  return snapshot(data);
}

export function stampChanges(data, previous, now) {
  // Compare with the last saved copy: changed or new items get the time now, removed ones are marked deleted.
  const current = snapshot(data);
  for (const [kind, items] of Object.entries(current)) {
    data.meta.updated[kind] ??= {};
    data.meta.deleted[kind] ??= {};
    for (const [id, json] of Object.entries(items)) {
      if (previous?.[kind]?.[id] !== json) data.meta.updated[kind][id] = now;
      delete data.meta.deleted[kind][id];
    }
    for (const id of Object.keys(previous?.[kind] ?? {})) {
      if (!(id in items)) {
        data.meta.deleted[kind][id] = now;
        delete data.meta.updated[kind][id];
      }
    }
  }
  return current;
}

export function stampAll(data, now) {
  // A restored backup becomes the newest version of everything.
  startTracking(data);
  for (const [kind, items] of Object.entries(itemsOf(data))) {
    for (const id of Object.keys(items)) data.meta.updated[kind][id] = now;
  }
  return snapshot(data);
}

export function merge(local, remote, lastSync = 0) {
  // Item by item, the most recent change wins (a tie goes to the Sheet). A deletion is a change too.
  // Returns the merged data and the local changes that a later change elsewhere replaced.
  const meta = (d) => ({ updated: d.meta?.updated ?? {}, deleted: d.meta?.deleted ?? {} });
  const lm = meta(local);
  const rm = meta(remote);
  const li = itemsOf(local);
  const ri = itemsOf(remote);
  const out = { updated: {}, deleted: {} };
  const kept = {};
  const replaced = [];
  for (const kind of new Set([...Object.keys(li), ...Object.keys(ri)])) {
    out.updated[kind] = {};
    out.deleted[kind] = {};
    kept[kind] = {};
    const ids = new Set([...Object.keys(li[kind] ?? {}), ...Object.keys(ri[kind] ?? {}),
      ...Object.keys(lm.deleted[kind] ?? {}), ...Object.keys(rm.deleted[kind] ?? {})]);
    for (const id of ids) {
      const side = (items, m) => {
        const item = items[kind]?.[id];
        const changed = m.updated[kind]?.[id] ?? (item ? 0 : -1);
        const deleted = m.deleted[kind]?.[id] ?? -1;
        return deleted > changed ? { gone: true, time: deleted } : item ? { item, time: changed } : { gone: true, time: -1 };
      };
      const l = side(li, lm);
      const r = side(ri, rm);
      const win = l.time > r.time ? l : r;
      if (win.gone) {
        if (win.time >= 0) out.deleted[kind][id] = win.time;
      } else {
        kept[kind][id] = win.item;
        out.updated[kind][id] = win.time;
      }
      // A change made here since the last sync that lost to a later change elsewhere is reported.
      const differs = JSON.stringify(l.gone ? null : l.item) !== JSON.stringify(r.gone ? null : r.item);
      if (win === r && differs && l.time > lastSync && r.time > lastSync && l.time >= 0) {
        replaced.push({ kind, id, mine: l.gone ? null : l.item, time: l.time });
      }
    }
  }
  const merged = { ...remote, ...local };
  for (const kind of LISTS) merged[kind] = Object.values(kept[kind] ?? {});
  merged.sessions.sort((a, b) => a.start - b.start);
  const single = (kind) => kept[kind]?._;
  merged.settings = { ...(single("settings") ?? {}) };
  for (const key of DEVICE_SETTINGS) if (key in (local.settings ?? {})) merged.settings[key] = local.settings[key];
  for (const key of STATE) delete merged[key];
  Object.assign(merged, single("state") ?? {});
  merged.rests = single("rests") ?? [];
  // Subjects and categories keep the order of the winning order, new ones at the end.
  const order = single("order") ?? { subjects: [], categories: [] };
  for (const kind of ["subjects", "categories"]) {
    const rank = (id) => { const i = (order[kind] ?? []).indexOf(id); return i < 0 ? 1e9 : i; };
    merged[kind].sort((a, b) => rank(a.id) - rank(b.id));
  }
  merged.meta = out;
  return { merged, replaced };
}

export function restoreMine(data, replaced, now) {
  // "Keep mine": put this device's versions back as the newest change.
  for (const { kind, id, mine } of replaced) {
    if (LISTS.includes(kind)) {
      data[kind] = data[kind].filter((item) => item.id !== id);
      if (mine) data[kind].push(mine);
    } else if (kind === "settings") data.settings = { ...data.settings, ...mine };
    else if (kind === "state") Object.assign(data, mine);
    else if (kind === "rests") data.rests = mine ?? [];
    else if (kind === "order") {
      for (const list of ["subjects", "categories"]) {
        const rank = (x) => { const i = mine[list].indexOf(x.id); return i < 0 ? 1e9 : i; };
        data[list].sort((a, b) => rank(a) - rank(b));
      }
    }
  }
  data.sessions?.sort((a, b) => a.start - b.start);
  return now;
}

export function dedupeFirstSync(local, remote) {
  // A device joining for the first time may hold its own copies of the same things (the same Notion import,
  // subjects typed again). Those copies are matched to the Sheet's and dropped, so nothing appears twice:
  // subjects and categories by name, tasks by name, due date and subject, sessions by start time.
  if (!remote) return { removed: 0 };
  const norm = (text) => String(text ?? "").trim().toLowerCase();
  const remap = { subjects: {}, categories: {} };
  let removed = 0;
  for (const kind of ["subjects", "categories"]) {
    const byName = new Map((remote[kind] ?? []).map((item) => [norm(item.name), item.id]));
    local[kind] = (local[kind] ?? []).filter((item) => {
      const match = byName.get(norm(item.name));
      if (match === undefined || match === item.id) return true;
      remap[kind][item.id] = match;
      removed++;
      return false;
    });
  }
  const field = { subject: "subjects", category: "categories" };
  const fix = (item) => {
    for (const [key, kind] of Object.entries(field)) if (item[key] in remap[kind]) item[key] = remap[kind][item[key]];
  };
  for (const kind of ["subjects", "categories"]) (local[kind] ?? []).forEach((item) => { if (item.parent in remap[kind]) item.parent = remap[kind][item.parent]; });
  for (const kind of ["tasks", "sessions", "plans"]) {
    for (const item of local[kind] ?? []) {
      fix(item);
      (item.parts ?? []).forEach(fix);
      (item.subtasks ?? []).forEach(fix);
    }
  }
  for (const key of Object.keys(local.focus_draft ?? {})) if (key in field) fix(local.focus_draft);
  const remoteTasks = new Set((remote.tasks ?? []).map((t) => `${norm(t.name)}|${t.due ?? ""}|${t.subject ?? ""}`));
  const remoteTaskIds = new Set((remote.tasks ?? []).map((t) => t.id));
  local.tasks = (local.tasks ?? []).filter((t) => {
    const same = !remoteTaskIds.has(t.id) && remoteTasks.has(`${norm(t.name)}|${t.due ?? ""}|${t.subject ?? ""}`);
    if (same) removed++;
    return !same;
  });
  const remoteStarts = (remote.sessions ?? []).map((r) => [r.id, r.start]);
  local.sessions = (local.sessions ?? []).filter((r) => {
    const same = remoteStarts.some(([id, start]) => id !== r.id && Math.abs(start - r.start) < 60);
    if (same) removed++;
    return !same;
  });
  return { removed };
}
