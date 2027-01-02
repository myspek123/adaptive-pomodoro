// Adaptive Pomodoro sync: the app sends its data here and reads it back.
// The full data sits in the hidden tab "_store" (split across cells, a cell holds 50,000 characters).
// The readable tabs are rewritten from it on every upload. A weekly copy goes to a hidden backup tab; two are kept.
// SYNC_KEY and SHEET_ID live in Secret.js, which is never put in the public code repository.

const STORE = "_store";
const CHUNK = 45000;
const BACKUPS_KEPT = 2;
const WEEK = 7 * 24 * 3600 * 1000;

function doGet() {
  // Opening the web address once in a browser is how the owner gives the script permission.
  return json({ ok: true, app: "Adaptive Pomodoro sync" });
}

function doPost(e) {
  let request;
  try { request = JSON.parse(e.postData.contents); } catch (error) { return json({ error: "The request could not be read." }); }
  if (!sameKey(String(request.key || ""), SYNC_KEY)) return json({ error: "The sync key is wrong." });
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const book = sheetBook();
    const store = storeTab(book);
    const rev = Number(store.getRange(1, 1).getValue() || 0);
    // A quick check: only the revision number, so devices can ask often whether anything changed.
    if (request.action === "rev") return json({ rev });
    // The device's regular check: nothing but the revision when it already has the latest, the data when not.
    if (request.action === "since") return Number(request.rev) === rev ? json({ rev }) : json({ rev, data: readStore(store) });
    if (request.action === "pull") return json({ rev, data: readStore(store) });
    if (request.action === "push") {
      // Only on top of the copy the device last read; otherwise it gets the newer copy to merge first.
      if (Number(request.base) !== rev) return json({ conflict: true, rev, data: readStore(store) });
      writeStore(store, request.data, rev + 1);
      writeTabs(book, request.data, request.timeZone || Session.getScriptTimeZone());
      weeklyBackup(book, store);
      return json({ rev: rev + 1 });
    }
    if (request.action === "status") return json({ rev, tabs: book.getSheets().map((s) => [s.getName(), Math.max(0, s.getLastRow() - 1)]) });
    return json({ error: "Unknown action." });
  } finally {
    lock.releaseLock();
  }
}

function json(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}

function sameKey(a, b) {
  // Compares every character, so the time taken does not reveal how much of the key was right.
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

function sheetBook() {
  return SpreadsheetApp.getActiveSpreadsheet() || SpreadsheetApp.openById(SHEET_ID);
}

function storeTab(book) {
  let tab = book.getSheetByName(STORE);
  if (!tab) {
    tab = book.insertSheet(STORE);
    tab.hideSheet();
  }
  return tab;
}

function readStore(tab) {
  const last = tab.getLastRow();
  if (last < 2) return null;
  const text = tab.getRange(2, 1, last - 1, 1).getValues().map((r) => r[0]).join("");
  return text ? JSON.parse(text) : null;
}

function writeStore(tab, data, rev) {
  const text = JSON.stringify(data);
  const parts = [];
  for (let i = 0; i < text.length; i += CHUNK) parts.push([text.slice(i, i + CHUNK)]);
  tab.clearContents();
  tab.getRange(1, 1).setValue(rev);
  if (parts.length) tab.getRange(2, 1, parts.length, 1).setNumberFormat("@").setValues(parts);
}

function weeklyBackup(book, store) {
  const props = PropertiesService.getScriptProperties();
  const last = Number(props.getProperty("lastBackup") || 0);
  if (Date.now() - last < WEEK) return;
  const name = "_backup " + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd");
  const copy = store.copyTo(book).setName(name);
  copy.hideSheet();
  const backups = book.getSheets().filter((s) => s.getName().indexOf("_backup ") === 0)
    .sort((a, b) => a.getName().localeCompare(b.getName()));
  while (backups.length > BACKUPS_KEPT) book.deleteSheet(backups.shift());
  props.setProperty("lastBackup", String(Date.now()));
}

// ---------- readable tabs ----------

function writeTabs(book, data, zone) {
  const date = (t) => (t ? Utilities.formatDate(new Date(t * 1000), zone, "dd/MM/yyyy") : "");
  const time = (t) => (t ? Utilities.formatDate(new Date(t * 1000), zone, "HH:mm") : "");
  const day = (iso) => (iso ? iso.slice(8, 10) + "/" + iso.slice(5, 7) + "/" + iso.slice(0, 4) : "");
  const minutes = (s) => Math.round((s || 0) / 60);
  const named = (list, id) => {
    const item = (list || []).find((x) => x.id === id);
    if (!item) return "";
    const parent = (list || []).find((x) => x.id === item.parent);
    return parent ? parent.name + " - " + item.name : item.name;
  };
  const subject = (id) => named(data.subjects, id);
  const category = (id) => named(data.categories, id);
  const sessions = (data.sessions || []).slice().sort((a, b) => b.start - a.start);
  fill(book, "Sessions", ["Date", "Start", "End", "Task", "Subject", "Category", "Work (min)", "Breaks (min)", "Notes"],
    sessions.map((r) => [date(r.start), time(r.start), time(r.end), r.task || "", subject(r.subject), category(r.category),
      minutes(r.actual), minutes(r.break_seconds), r.notes || ""]));
  const tasks = data.tasks || [];
  fill(book, "Tasks", ["Task", "Subject", "Type", "Due", "Done", "Notes"],
    tasks.map((t) => [t.name, subject(t.subject), category(t.category), day(t.due), t.done ? "Yes" : "No", t.notes || ""]));
  fill(book, "Subtasks", ["Task", "Subtask", "Subject", "Type", "Due", "Done"],
    tasks.flatMap((t) => (t.subtasks || []).map((s) => [t.name, s.name, subject(s.subject !== undefined ? s.subject : t.subject),
      category(s.category !== undefined ? s.category : t.category), day(s.due !== undefined ? s.due : t.due), s.done ? "Yes" : "No"])));
  const list = (items) => (items || []).map((x) => [x.parent ? named(items, x.parent) : "", x.name, x.color || ""]);
  fill(book, "Subjects", ["Group", "Subject", "Color"], list(data.subjects));
  fill(book, "Categories", ["Group", "Category", "Color"], list(data.categories));
  fill(book, "Planned blocks", ["Task", "Subject", "Category", "First day", "Time", "Length (min)", "Repeat"],
    (data.plans || []).map((p) => [p.task || "", subject(p.subject), category(p.category), day((p.when || "").split(" ")[0]),
      (p.when || "").split(" ")[1] || "", minutes(p.duration), p.repeat || ""]));
  const settings = data.settings || {};
  fill(book, "Settings", ["Setting", "Value"], Object.keys(settings).sort().filter((k) => k !== "app_icon" && k !== "look")
    .map((k) => [k, typeof settings[k] === "object" ? JSON.stringify(settings[k]) : String(settings[k])]));
}

function fill(book, name, header, rows) {
  let tab = book.getSheetByName(name);
  if (!tab) tab = book.insertSheet(name);
  tab.clearContents();
  const all = [header].concat(rows);
  // Every value is written as text, so dates and times show exactly as the app writes them.
  tab.getRange(1, 1, all.length, header.length).setNumberFormat("@").setValues(all.map((r) => r.map((v) => (v === null || v === undefined ? "" : v))));
  tab.getRange(1, 1, 1, header.length).setFontWeight("bold");
  tab.setFrozenRows(1);
}
