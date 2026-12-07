// Capture frames of the startup splash at fixed times, for brand/promo/make-teaser.sh.
// Opens the page in headless Chrome and, for each time, pauses every animation at that time and
// takes a screenshot over the DevTools protocol.
// REPO=<project root> node --experimental-websocket capture.mjs <index.html> <outDir> <times...|"every:<stepMs>:<endMs>"> [--scale=1]
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const [source, outDir, ...rest] = process.argv.slice(2);
const scaleArg = rest.find(a => a.startsWith("--scale="));
const scale = scaleArg ? Number(scaleArg.slice(8)) : 1;
let times = rest.filter(a => !a.startsWith("--"));
if (times[0]?.startsWith("every:")) {
  const [, step, end] = times[0].split(":").map(Number);
  times = [];
  for (let t = 0; t <= end; t += step) times.push(t);
}
mkdirSync(outDir, { recursive: true });

// The source index.html with its module script removed (the app must not run) and Inter bold
// declared, as the built app's stylesheet does.
const repo = process.env.REPO || dirname(source);
const fonts = join(repo, "public/fonts/inter-bold.otf");
const fontMedium = join(repo, "public/fonts/inter-medium.otf");
const html = readFileSync(source, "utf8")
  .replace(/<script type="module"[^>]*><\/script>/g, "")
  .replace("<style>", `<style>@font-face{font-family:Inter;src:url("file://${fonts}");font-weight:700}@font-face{font-family:Inter;src:url("file://${fontMedium}");font-weight:500}`);
const page = join(outDir, "harness.html");
writeFileSync(page, html);

const port = 9333;
const chrome = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", [
  "--headless=new", `--remote-debugging-port=${port}`, "--window-size=1920,1080", "--hide-scrollbars",
  "--force-device-scale-factor=1", `--user-data-dir=${join(outDir, ".profile")}`, "--allow-file-access-from-files", "about:blank",
], { stdio: "ignore" });

const sleep = ms => new Promise(r => setTimeout(r, ms));
let target;
for (let i = 0; i < 50 && !target; i += 1) {
  await sleep(200);
  try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === "page"); } catch { /* not up yet */ }
}
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener("open", r));
let id = 0;
const pending = new Map();
ws.addEventListener("message", e => { const m = JSON.parse(e.data); pending.get(m.id)?.(m); });
const send = (method, params = {}) => new Promise(r => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });

await send("Emulation.setDeviceMetricsOverride", { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url: `file://${page}` });
await sleep(1500);
await send("Runtime.evaluate", { expression: "document.fonts.ready", awaitPromise: true });
for (const t of times) {
  await send("Runtime.evaluate", { expression: `(() => {
    const s = document.getElementById("boot-splash"); s.classList.add("play");
    document.getAnimations().forEach(a => { a.pause(); a.currentTime = ${t}; });
  })()` });
  await sleep(60);
  const shot = await send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: 1920, height: 1080, scale } });
  writeFileSync(join(outDir, `f${String(t).padStart(5, "0")}.png`), Buffer.from(shot.result.data, "base64"));
}
ws.close();
chrome.kill();
console.log(`${times.length} frames`);
