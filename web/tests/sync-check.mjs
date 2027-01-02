// Two devices syncing through a stand-in for the Google Sheet script, in real Chrome.
// 127.0.0.1 and localhost are different sites to the browser, so they keep separate data like a PC and a phone.
// Usage: node tests/sync-check.mjs <port of the app server> <screenshot folder>
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [appPort, shots] = process.argv.slice(2);
const KEY = "test-key-0123456789abcdef";
// The stand-in keeps one copy and a revision number, and refuses an upload made on top of an older copy.
const sheet = { rev: 0, data: null, pushes: 0, delay: 0 };
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => { body += c; });
  req.on("end", () => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    if (req.method !== "POST") return res.end("{}");
    const r = JSON.parse(body);
    const reply = r.key !== KEY ? { error: "The sync key is wrong." }
      : r.action === "pull" ? { rev: sheet.rev, data: sheet.data }
      : r.action === "since" ? (r.rev === sheet.rev ? { rev: sheet.rev } : { rev: sheet.rev, data: sheet.data })
      : r.action === "push" ? (r.base !== sheet.rev ? { conflict: true, rev: sheet.rev, data: sheet.data }
        : (sheet.data = r.data, sheet.pushes++, { rev: ++sheet.rev })) : { error: "Unknown action." };
    res.setHeader("Content-Type", "application/json");
    // Google takes about 2 seconds per request; the timing check below imitates that.
    setTimeout(() => res.end(JSON.stringify(reply)), sheet.delay);
  });
});
await new Promise((r) => server.listen(8793, "127.0.0.1", r));
const SHEET = "http://127.0.0.1:8793/macros/s/test/exec";

const chromePath = ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe"].find(existsSync);
const profile = mkdtempSync(join(tmpdir(), "pomodoro-sync-"));
const chrome = spawn(chromePath, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--window-size=1366,900", "about:blank"], { stdio: "ignore" });
process.on("exit", () => { if (chrome.pid) spawnSync("taskkill", ["/PID", String(chrome.pid), "/T", "/F"]); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let port;
for (let i = 0; i < 50 && !port; i++) { await sleep(200); try { port = Number(readFileSync(join(profile, "DevToolsActivePort"), "utf8").split(/\r?\n/, 1)[0]); } catch {} }
const pages = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).filter((t) => t.type === "page");
const second = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json();
const errors = [];
async function connect(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", (event) => reject(event.error ?? new Error(event.message)), { once: true });
  });
  let next = 0;
  const pending = new Map();
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++next;
    const timeout = setTimeout(() => reject(new Error(`Chrome did not answer ${method}`)), 15000);
    pending.set(id, (reply) => { clearTimeout(timeout); resolve(reply); });
    ws.send(JSON.stringify({ id, method, params }));
  });
  await send("Runtime.enable");
  await send("Page.enable");
  const run = async (expression) => {
    const res = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (res.result.exceptionDetails) throw new Error(`${expression}\n${res.result.exceptionDetails.exception?.description}`);
    return res.result.result.value;
  };
  const shot = async (name) => writeFileSync(join(shots, `${name}.png`), Buffer.from((await send("Page.captureScreenshot", { format: "png" })).result.data, "base64"));
  return { send, run, shot };
}
const check = (ok, message) => { console.log(`${ok ? "ok  " : "FAIL"} ${message}`); if (!ok) process.exitCode = 1; };

const pc = await connect(pages[0]);
const phone = await connect(second);
await pc.send("Page.navigate", { url: `http://127.0.0.1:${appPort}/` });
await phone.send("Page.navigate", { url: `http://localhost:${appPort}/` });
await sleep(8000);

// The PC already has data from before sync existed.
await pc.run(`(() => { const now = Date.now() / 1000;
  localStorage.setItem("adaptive-pomodoro", JSON.stringify({ version: 1, sessions: [{ id: "old1", start: now - 7200, end: now - 3600, actual: 3600,
    planned: 0, break_seconds: 0, pauses: [], breaks: [], status: "ended", task: "Old essay", subject: "", category: "", notes: "" }],
    tasks: [{ id: "t1", name: "Essay", subject: "", category: "", due: "", notes: "", done: false }], settings: { daily: 75 } }));
  sessionStorage.setItem("page", "Data"); location.reload(); })()`);
await sleep(1500);
const connectTo = (d) => d.run(`(() => { document.querySelector("#sync-url").value = ${JSON.stringify(SHEET)};
  document.querySelector("#sync-key").value = ${JSON.stringify(KEY)}; document.querySelector("#sync-on").click(); })()`);
// The address check accepts only Google's address; the stand-in is allowed by putting the settings in directly.
const connectDirect = (d) => d.run(`(() => { localStorage.setItem("adaptive-pomodoro-sync", JSON.stringify({ url: ${JSON.stringify(SHEET)}, key: ${JSON.stringify(KEY)}, lastSync: 0 }));
  location.reload(); })()`);
await connectTo(pc);
check(await pc.run(`document.querySelector("#sync-status") === null || !localStorage.getItem("adaptive-pomodoro-sync")`), "the Connect button refuses an address that is not a Google script address");
await connectDirect(pc);
for (let i = 0; i < 40 && !sheet.pushes; i++) await sleep(250);
check(sheet.pushes >= 1 && sheet.data?.sessions?.length === 1 && sheet.data.settings.daily === 75, "the first sync uploads everything the PC had");
await pc.run(`document.querySelector('[data-page="Settings"]').click(); document.querySelector('[data-section="Data"]').click();`);
await sleep(300);
check(await pc.run(`/^Last synced \\d{2}\\/\\d{2}\\/\\d{4} \\d{2}:\\d{2}$/.test(document.querySelector("#sync-status").textContent)`), "Settings, Data says when it last synced");
await pc.shot("sync-1-connected");
await pc.run(`document.querySelector("#sync-qr").click()`);
check(await pc.run(`!document.querySelector("#sync-qr-box").hidden && document.querySelector("#sync-qr-box svg") !== null`),
  "Connect a phone shows a QR code");
await pc.shot("sync-1b-qr");
await pc.run(`document.querySelector("#sync-qr").click()`);

// The phone had its own copy of the same task before connecting: after joining it appears once.
await phone.run(`(() => { localStorage.setItem("adaptive-pomodoro", JSON.stringify({ version: 1,
  tasks: [{ id: "phone-essay", name: "Essay", subject: "", category: "", due: "", notes: "", done: false },
    { id: "phone-only", name: "Phone task", subject: "", category: "", due: "", notes: "", done: false }] }));
  sessionStorage.setItem("page", "Data"); location.reload(); })()`);
await sleep(1200);
await connectDirect(phone);
await sleep(2500);
check(await phone.run(`pomodoro.timer.data.sessions.length === 1 && pomodoro.timer.settings.daily === 75
  && pomodoro.timer.data.tasks.filter((t) => t.name === "Essay").length === 1 && pomodoro.timer.data.tasks.some((t) => t.name === "Phone task")`),
  "a new device downloads everything from the Sheet, keeps its own tasks, and the same task appears once");
await phone.run(`pomodoro.timer.data.tasks = pomodoro.timer.data.tasks.filter((t) => t.id !== "phone-only"); pomodoro.timer.save(); document.querySelector("#sync-now")?.click();`);
await sleep(2000);

// Different changes on the two devices are both kept.
await phone.run(`pomodoro.timer.data.tasks[0].done = true; pomodoro.timer.save();`);
await pc.run(`pomodoro.timer.data.tasks.push({ id: "t2", name: "Lab report", subject: "", category: "", due: "", notes: "", done: false }); pomodoro.timer.save();`);
await sleep(7500);
await phone.run(`pomodoro.render(); window.dispatchEvent(new Event("focus"))`);
await phone.run(`(async () => { document.querySelector('[data-page="Settings"]').click(); document.querySelector('[data-section="Data"]').click(); document.querySelector("#sync-now").click(); })()`);
await pc.run(`document.querySelector("#sync-now").click()`);
await sleep(2500);
await phone.run(`document.querySelector("#sync-now").click()`);
await sleep(2000);
const state = (d) => d.run(`JSON.stringify(pomodoro.timer.data.tasks.map((t) => [t.name, t.done]))`);
check(await pc.run(`pomodoro.timer.data.tasks.length === 2 && pomodoro.timer.data.tasks.find((t) => t.id === "t1").done === true`)
  && await phone.run(`pomodoro.timer.data.tasks.some((t) => t.name === "Lab report")`), `a task ticked on the phone and a task added on the PC both reach both devices (${await state(pc)})`);

// The same task changed on both: the later change wins and the other device is told, with Keep mine.
await pc.run(`pomodoro.timer.data.tasks.find((t) => t.id === "t2").name = "Lab report draft"; pomodoro.timer.save();`);
await sleep(300);
await phone.run(`pomodoro.timer.data.tasks.find((t) => t.id === "t2").name = "Lab report final"; pomodoro.timer.save();`);
await phone.run(`document.querySelector("#sync-now").click()`);
await sleep(2000);
await pc.run(`document.querySelector("#sync-now").click()`);
await sleep(2000);
check(await pc.run(`pomodoro.timer.data.tasks.find((t) => t.id === "t2").name === "Lab report final" && document.querySelector("#sync-banner")?.textContent.includes("Lab report draft")`),
  "the later change wins, and the device whose change was replaced shows which one");
await pc.shot("sync-2-replaced");
await pc.run(`document.querySelector("#sync-banner [data-keep-mine]").click()`);
await sleep(300);
check(await pc.run(`pomodoro.timer.data.tasks.find((t) => t.id === "t2").name === "Lab report draft"`), "Keep mine puts this device's version back");
await pc.run(`document.querySelector("#sync-now").click()`);
await sleep(2000);
await phone.run(`document.querySelector("#sync-now").click()`);
await sleep(2000);
check(await phone.run(`pomodoro.timer.data.tasks.find((t) => t.id === "t2").name === "Lab report draft"`), "and that version then reaches the other device");

// A deleted task stays deleted on the other device.
await pc.run(`pomodoro.timer.data.tasks = pomodoro.timer.data.tasks.filter((t) => t.id !== "t2"); pomodoro.timer.save(); document.querySelector("#sync-now").click();`);
await sleep(2000);
await phone.run(`document.querySelector("#sync-now").click()`);
await sleep(2000);
check(await phone.run(`!pomodoro.timer.data.tasks.some((t) => t.id === "t2")`), "a task deleted on one device is deleted on the other");

// Speed: with Google's usual 2 seconds per request, a change shows on the other device within 10 seconds, no clicks.
sheet.delay = 1900;
await phone.send("Page.bringToFront");
await phone.send("Emulation.setFocusEmulationEnabled", { enabled: true });
await pc.send("Emulation.setFocusEmulationEnabled", { enabled: true });
await sleep(6000);
await pc.run(`(() => {
  window.interruptedReads = 0;
  window.startedRead = new Promise((resolve) => {
    const realFetch = window.fetch;
    window.fetch = (...args) => {
      if (args[1]?.signal && JSON.parse(args[1].body).action === "since") {
        args[1].signal.addEventListener("abort", () => window.interruptedReads++, { once: true });
        resolve();
      }
      return realFetch(...args);
    };
  });
})()`);
await pc.run(`window.dispatchEvent(new Event("focus")); window.startedRead`);
const started = Date.now();
await pc.run(`pomodoro.timer.data.tasks.push({ id: "speed", name: "Speed test", subject: "", category: "", due: "", notes: "", done: false }); pomodoro.timer.save();`);
let arrived = 0;
for (let i = 0; i < 80 && !arrived; i++) {
  await sleep(250);
  if (await phone.run(`pomodoro.timer.data.tasks.some((t) => t.id === "speed")`)) arrived = (Date.now() - started) / 1000;
}
check(arrived > 0 && arrived <= 10, `a change on one device shows on the other by itself in ${arrived ? arrived.toFixed(1) + " seconds" : "more than 20 seconds"}`);
check(await pc.run("window.interruptedReads === 1"), "a local edit interrupts a pending read so it can upload immediately");
sheet.delay = 0;

// Once in step, devices stop sending: nothing is re-sent while nothing changes.
{
  const before = sheet.pushes;
  await sleep(12000);
  check(sheet.pushes === before, `no uploads while nothing changes (${sheet.pushes - before} in 12 seconds)`);
}

// A wrong key is reported in words.
await phone.run(`(() => { const c = JSON.parse(localStorage.getItem("adaptive-pomodoro-sync")); c.key = "wrong-key-wrong-key"; localStorage.setItem("adaptive-pomodoro-sync", JSON.stringify(c));
  document.querySelector("#sync-now").click(); })()`);
await sleep(1500);
check(await phone.run(`document.querySelector("#sync-status").textContent`) === "Sync failed: The sync key is wrong.", "a wrong key shows: Sync failed: The sync key is wrong.");
await phone.shot("sync-3-failed");

// Opening the QR code's link connects the device and removes the key from the address bar.
await phone.run(`(() => { localStorage.removeItem("adaptive-pomodoro-sync");
  const code = encodeURIComponent(btoa(JSON.stringify({ url: "https://script.google.com/macros/s/TEST_ONLY/exec", key: "k-0123456789abcdefgh" })));
  location.href = location.pathname + "#connect=" + code; location.reload(); })()`);
await sleep(1500);
check(await phone.run(`JSON.parse(localStorage.getItem("adaptive-pomodoro-sync") || "{}").key === "k-0123456789abcdefgh" && !location.hash`),
  "opening the QR code's link connects the device and clears the key from the address bar");

check(errors.length === 0, `no browser errors${errors.length ? ": " + errors.join(" | ") : ""}`);
server.close();
process.exit();
