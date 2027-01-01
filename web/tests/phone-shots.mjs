// Phone-size screenshots of every screen, with a check for sideways scrolling. Usage: node tests/phone-shots.mjs <app url> <screenshot folder>
﻿// Click-through check in real Chrome, driven over the DevTools protocol (no extra packages).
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
await new Promise((r) => ws.addEventListener("open", r));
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
await send("Emulation.setDeviceMetricsOverride", { width: 412, height: 915, deviceScaleFactor: 1, mobile: true });
await run(`(() => { const at = (d, h, m = 0) => { const x = new Date(); x.setDate(x.getDate() + d); x.setHours(h, m, 0, 0); return x.getTime() / 1000; };
  const iso = (d) => { const x = new Date(); x.setDate(x.getDate() + d); return x.toISOString().slice(0, 10); };
  localStorage.setItem("adaptive-pomodoro", JSON.stringify({ version: 1,
    subjects: [{ id: "h", name: "History - HL", color: "#d5a187" }, { id: "m", name: "Math AA", color: "#92b5c8" }],
    sessions: [{ id: "a", start: at(0, 9), end: at(0, 10, 15), actual: 4200, planned: 0, break_seconds: 300, pauses: [], breaks: [[at(0, 9, 40), at(0, 9, 45)]], status: "ended", task: "Source analysis", subject: "h", category: "0", notes: "" },
      { id: "b", start: at(-1, 16), end: at(-1, 17), actual: 3600, planned: 0, break_seconds: 0, pauses: [], breaks: [], status: "ended", task: "Problem set 4", subject: "m", category: "2", notes: "" }],
    tasks: [{ id: "t1", name: "Paper 2 practice essay", subject: "h", category: "0", due: iso(1), notes: "Use the new rubric", done: false,
      subtasks: [{ id: "s1", name: "Find sources", done: true }, { id: "s2", name: "Outline", done: false }] },
      { id: "t2", name: "Problem set 5", subject: "m", category: "2", due: iso(3), notes: "", done: false }] }));
  location.reload(); })()`);
await sleep(1500);
const pages = [["Timer", ""], ["Tasks", ""], ["Calendar", "Month"], ["Calendar", "Week"], ["Calendar", "Day"], ["Settings", "Data"], ["Settings", "Insights"], ["Settings", "Appearance"]];
for (const [page, sub] of pages) {
  await run(`document.querySelector("#menu-toggle").click(); document.querySelector('#nav [data-page="${page}"]').click();`);
  await sleep(300);
  if (page === "Calendar") await run(`document.querySelector('[data-span="${sub}"]').click()`);
  if (page === "Settings") await run(`document.querySelector('[data-section="${sub}"]').click()`);
  await sleep(300);
  const wide = await run(`document.documentElement.scrollWidth > innerWidth + 1 ? [...document.querySelectorAll("body *")].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).slice(0, 4).map((e) => e.tagName + "." + e.className).join(" | ") : ""`);
  console.log(page, sub, wide ? "SIDEWAYS: " + wide : "fits");
  await shot(`m-${page}-${sub || "main"}`.toLowerCase());
}
await run(`document.querySelector("#menu-toggle").click(); document.querySelector('#nav [data-page="Tasks"]').click();`);
await sleep(300);
await run(`document.querySelector("#task-list .task-row").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`);
await sleep(300);
console.log("editor", await run(`document.querySelector("dialog").getBoundingClientRect().right <= innerWidth ? "fits" : "too wide"`));
await shot("m-task-editor");
await run(`document.querySelector("#f-due").click()`);
await sleep(400);
await shot("m-mini-calendar");
console.log("errors", errors.join(" | ") || "none");
ws.close(); chrome.kill();
