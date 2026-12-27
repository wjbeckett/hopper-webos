#!/usr/bin/env node
// Speed budget check (#254): times a launch, opening a title, starting playback, a seek and
// held-key navigation on Home, through the Chrome DevTools Protocol, and prints a table and JSON
// to compare one release with the last.
//
//   On a TV (Developer Mode on, the app installed, signed in, a profile chosen):
//     TV_HOST=<tv address> WEBOS_DEVICE=<name> node scripts/speed-budget.mjs --play 0:0 --play 2:1
//   In a desktop Chrome started with --remote-debugging-port=<port>, on the dev server:
//     node scripts/speed-budget.mjs --cdp http://127.0.0.1:<port> --play 0:0
//
// Run with --help for every option. Needs Node 22 (or Node 20.10+ with --experimental-websocket)
// and no packages. It sends remote keys only: it never signs out and never writes localStorage
// itself (the app saves its own route as usual). Playing a title moves its resume position by
// the few seconds it plays plus the skips (about a minute); it never skips with under three
// minutes left and never plays to the end. Nothing personal is printed: no server address,
// title, token or URL.
import { execFile } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

// Budgets in ms (frames: dropped frames per second of holding). null = not set yet. Set from the
// first TV run (LG 50UQ9000PSD, webOS 22, 2026-12-20); keep them in step with "Speed budgets" in
// docs/PERFORMANCE.md.
const BUDGETS = {
  launch: 7000,
  details: 500,
  back: 1000,
  playDirect: 4000,
  playHls: 5000,
  seekDirect: 3500,
  seekHls: 8000,
  holdDown: 40,
  holdRight: 25
};

const HELP = `Usage: node scripts/speed-budget.mjs [options]

Target (one of):
  TV_HOST=<address>        The TV's inspector (port 9998, or TV_PORT). Launches are cold: the app
                           is closed and started with ares-launch (WEBOS_DEVICE, WEBOS_APP_ID).
  --cdp <url>              A desktop Chrome's debugging endpoint, e.g. http://127.0.0.1:9223.
                           Launches are page reloads.
Options:
  --target <text>          Pick the page whose URL contains this (default: the app ID on a TV,
                           otherwise the first ordinary page).
  --only <list>            Comma-separated steps: launch,details,play,frames (default: all).
  --runs <n>               Launches, title opens and held-key runs (default 3).
  --details <row:col>      Home card to open for the Details step (default 0:0).
  --play <row:col>         Home card to play; repeat for more (default 0:0). Pick one title the
                           TV plays directly and one it plays over HLS: the output says which.
  --seeks <n>              Seeks per play (default 2), each a skip forward.
  --soak <minutes>         A long session instead of the steps above (#363): opens a title, plays the
                           next --play card for --watch seconds with its skips, and samples memory on
                           Home, over and over. Held keys are measured at the start and the end.
  --watch <s>              Seconds each title plays in a soak, on top of its skips (default 60).
  --row <n>                Home row to hold Right along (default: the first with 10 cards).
  --hold <ms>             How long Down and Right are held (default 3000).
  --repeat <ms>            Key repeat interval while held (default 80).
  --synthetic-keys         Dispatch keys inside the page instead of Input.dispatchKeyEvent. On a TV,
                           held keys are always dispatched inside the page.
  --compare <file.json>    A previous run's JSON: adds its medians as a column.
  --out <file.json>        Write the JSON there instead of printing it.
  --verbose                Log each step.`;

// ---------------------------------------------------------------------------------------------
// Arguments

const args = process.argv.slice(2);
const options = { row: null, only: null, runs: 3, details: "0:0", play: [], seeks: 2, hold: 3000, repeat: 80, synthetic: false, compare: null, soak: null, watch: 60, out: null, verbose: false, cdp: null, target: null };
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  const value = () => { const next = args[++i]; if (next == null) fail(`${arg} needs a value`); return next; };
  if (arg === "--help" || arg === "-h") { console.log(HELP); process.exit(0); }
  else if (arg === "--cdp") options.cdp = value().replace(/\/$/, "");
  else if (arg === "--target") options.target = value();
  else if (arg === "--only") options.only = value().split(",").map(s => s.trim()).filter(Boolean);
  else if (arg === "--runs") options.runs = positive(value(), arg);
  else if (arg === "--details") options.details = cardSpec(value(), arg);
  else if (arg === "--play") options.play.push(cardSpec(value(), arg));
  else if (arg === "--seeks") options.seeks = positive(value(), arg, true);
  else if (arg === "--soak") options.soak = positive(value(), arg);
  else if (arg === "--watch") options.watch = positive(value(), arg);
  else if (arg === "--row") options.row = positive(value(), arg, true);
  else if (arg === "--hold") options.hold = positive(value(), arg);
  else if (arg === "--repeat") options.repeat = positive(value(), arg);
  else if (arg === "--synthetic-keys") options.synthetic = true;
  else if (arg === "--compare") options.compare = value();
  else if (arg === "--out") options.out = value();
  else if (arg === "--verbose") options.verbose = true;
  else fail(`Unknown option ${arg}. See --help.`);
}
if (!options.play.length) options.play.push("0:0");
const STEPS = ["launch", "details", "play", "frames"];
if (options.only) for (const step of options.only) if (!STEPS.includes(step)) fail(`Unknown step "${step}". Steps: ${STEPS.join(", ")}`);
const wants = step => !options.only || options.only.includes(step);

if (typeof WebSocket === "undefined") fail("This needs Node 22, or Node 20.10+ run with --experimental-websocket.");
const TV_HOST = process.env.TV_HOST;
const ON_TV = Boolean(TV_HOST) && !options.cdp;
if (!ON_TV && !options.cdp) fail("Set TV_HOST to the TV's address, or pass --cdp <url> for a desktop Chrome. See --help.");
const ENDPOINT = ON_TV ? `http://${TV_HOST}:${process.env.TV_PORT || 9998}` : options.cdp;
const DEVICE = process.env.WEBOS_DEVICE || "livingroom";
const APP = process.env.WEBOS_APP_ID || "com.hopperapp.hopper";
const TARGET = options.target || (ON_TV ? APP : null);

function fail(message) { console.error(`speed-budget: ${message}`); process.exit(1); }
function positive(text, name, zeroOk = false) { const n = Number(text); if (!Number.isInteger(n) || n < (zeroOk ? 0 : 1)) fail(`${name} needs a whole number`); return n; }
function cardSpec(text, name) { if (!/^\d+:\d+$/.test(text)) fail(`${name} takes row:col, e.g. 0:0`); return text; }
const log = (...parts) => { if (options.verbose) console.error("  ·", ...parts); };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const withTimeout = (promise, ms, what) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error(`${what} timed out after ${Math.round(ms / 1000)} s`)), ms))]);

// ---------------------------------------------------------------------------------------------
// DevTools connection

async function findPage() {
  let lastError = "no answer";
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      const targets = await (await fetch(`${ENDPOINT}/json`, { signal: AbortSignal.timeout(2000) })).json();
      const pages = targets.filter(t => t.type === "page" && t.webSocketDebuggerUrl && !/^(devtools|chrome|chrome-extension):/.test(t.url));
      const page = TARGET ? pages.find(t => t.url.includes(TARGET)) : pages[0];
      if (page) return page;
      lastError = pages.length ? "no page matched --target" : "no page open";
    } catch (error) {
      lastError = error.cause?.code || error.name || String(error);
    }
    await sleep(250);
  }
  throw new Error(`Couldn't find the app's page on the inspector (${lastError}). ${ON_TV ? "Is Developer Mode on and the app running?" : "Is Chrome running with --remote-debugging-port and the app open?"}`);
}

async function connect() {
  const page = await findPage();
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await withTimeout(new Promise((resolve, reject) => { ws.addEventListener("open", resolve); ws.addEventListener("error", () => reject(new Error("The inspector refused the connection. Close any other inspector window on the page and try again."))); }), 10000, "Connecting to the inspector");
  let id = 0;
  const pending = new Map();
  let closed = false;
  ws.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) { pending.get(message.id)(message); pending.delete(message.id); }
  });
  ws.addEventListener("close", () => { closed = true; for (const resolve of pending.values()) resolve({ error: { message: "connection closed" } }); pending.clear(); });
  const send = (method, params = {}, timeoutMs = 15000) => {
    if (closed) return Promise.reject(new Error(`${method}: the inspector connection is closed`));
    const n = ++id;
    const reply = new Promise(resolve => { pending.set(n, resolve); ws.send(JSON.stringify({ id: n, method, params })); });
    return withTimeout(reply, timeoutMs, method).then(message => {
      if (message.error) throw new Error(`${method}: ${message.error.message}`);
      return message.result;
    });
  };
  const evaluate = async (expression, { await: awaitPromise = false, timeoutMs = 15000 } = {}) => {
    const result = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise }, timeoutMs + 2000);
    if (result.exceptionDetails) throw new Error(`In the page: ${result.exceptionDetails.exception?.description?.split("\n")[0] || result.exceptionDetails.text}`);
    return result.result?.value;
  };
  // A page whose window doesn't have focus (another app or a TV overlay in front, the screen off)
  // still moves document.activeElement, but fires no focus events: Home builds no rows and the
  // hero never changes, so a held key drops no frames and reads as perfect (#582). Emulated focus
  // makes the page act focused for as long as this connection is open.
  await send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => { /* older inspectors: measured as before */ });
  return { send, evaluate, close: () => { try { ws.close(); } catch { /* already closed */ } } };
}

// ---------------------------------------------------------------------------------------------
// Code injected into the page. ES2017 only, no optional chaining: it runs on Chrome 79.
// It only reads state (focus, the video's clock); no layout reads.

const PAGE_HELPERS = String.raw`(function () {
  // Replaces a copy left by an earlier run on the same page.
  var old = window.__speedBudget;
  if (old && old.onKey) window.removeEventListener("keydown", old.onKey, true);
  var sb = window.__speedBudget = { keydownAt: null };
  // The video's clock at the press, read before the player handles the key: by the time a watcher
  // starts, the player may already have seeked and the video reports the target.
  // The seek bar's position, in the title's time: a replan starts a stream whose clock counts from
  // another origin, so a replanned skip's jump is read from the bar (#365). After a replan the bar
  // holds the target until playback reaches it, so a skip that lands a little short still reads as
  // the full skip; the budget is on the time, not the jump.
  function barAt() { var s = document.querySelector(".player-shell [role=slider][aria-valuenow]"); var n = s ? Number(s.getAttribute("aria-valuenow")) : NaN; return isFinite(n) ? n : null; }
  sb.onKey = function () { if (sb.keydownAt == null) { sb.keydownAt = performance.now(); var v = video(); sb.keyVideoTime = v ? v.currentTime : null; sb.keyBar = barAt(); } };
  window.addEventListener("keydown", sb.onKey, true);
  sb.arm = function () { sb.keydownAt = null; sb.keyVideoTime = null; sb.keyBar = null; return true; };
  function active() { return document.activeElement; }
  function inside(selector) { var a = active(); return !!(a && a.closest && a.closest(selector)); }
  sb.is = {
    home: function () { return !document.getElementById("boot-splash") && !document.querySelector(".player-shell") && inside(".home-screen .media-card"); },
    homeScreen: function () { return !!document.querySelector("main.home-screen") && !document.querySelector(".player-shell"); },
    details: function () { return inside("main.details-shell, main.series-screen"); },
    player: function () { return !!document.querySelector(".player-shell"); }
  };
  sb.pageKind = function () { return document.querySelector("main.series-screen") ? "series" : document.querySelector("main.details-shell") ? "details" : document.querySelector("main.home-screen") ? "home" : "other"; };
  // Resolves on the frame after cond() holds, with ms since the last armed key press.
  sb.until = function (name, timeoutMs) { return new Promise(function (resolve) {
    var start = performance.now();
    (function tick() {
      if (sb.is[name]()) { requestAnimationFrame(function () { resolve(JSON.stringify({ ok: true, ms: sb.keydownAt == null ? null : performance.now() - sb.keydownAt })); }); return; }
      if (performance.now() - start > timeoutMs) { resolve(JSON.stringify({ ok: false })); return; }
      requestAnimationFrame(tick);
    })();
  }); };
  function video() { return document.querySelector(".player-shell video") || document.querySelector("video"); }
  function delivery(v) {
    var src = v.currentSrc || v.src || "";
    // hls.js plays from a blob: URL. Where it can't run, the app hands Silo's HLS playlist
    // (.../master.m3u8, the same test as the player's isHls) to the video element itself.
    var kind = /^blob:/.test(src) || /\.m3u8$/i.test(src.split("?")[0]) ? "hls" : /^(https?|file):/.test(src) ? "direct" : "unknown";
    return { kind: kind, audioOnly: v.readyState >= 1 && !v.videoWidth };
  }
  // Play to first frame. "rvfc" is requestVideoFrameCallback (may not fire where the TV draws
  // video on its own layer); "advancing" is the clock moving while playing, sampled per frame.
  sb.watchPlay = function (timeoutMs) { return new Promise(function (resolve) {
    var start = performance.now(); var r = { events: [] }; var hooked = null; var base = null;
    function at() { return sb.keydownAt == null ? null : Math.round(performance.now() - sb.keydownAt); }
    function hook(v) {
      hooked = v; base = null;
      if (r.videoElement == null) r.videoElement = at();
      ["loadedmetadata", "canplay", "playing", "waiting", "seeking", "seeked", "error"].forEach(function (name) {
        v.addEventListener(name, function () { if (r.events.length < 40) r.events.push([name, at()]); if (name === "playing" && r.playing == null) r.playing = at(); if (name === "error") r.error = v.error ? v.error.code : -1; });
      });
      // The first frame presented once playing: a frame shown before that (a paused frame while
      // the player positions the stream) is noted as firstPicture only.
      if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(function frame() {
        if (r.firstPicture == null) r.firstPicture = at();
        if (r.playing != null) { if (r.rvfc == null) r.rvfc = at(); return; }
        if (hooked === v) v.requestVideoFrameCallback(frame);
      });
    }
    (function tick() {
      var v = video();
      if (v && v !== hooked) hook(v);
      // Moving means the clock ran on from the frame before by less than a second. Not past the first
      // reading: webOS reports a direct-play start or seek at the time asked for, then plays from the
      // keyframe before it, so the clock can run for seconds below that first reading.
      if (v && r.playing != null && !v.paused && !v.seeking && v.readyState >= 3) {
        if (base != null && r.advancing == null && v.currentTime > base + 0.01 && v.currentTime < base + 1) { r.advancing = at(); r.delivery = delivery(v); }
        base = v.currentTime;
      } else base = null;
      var waited = performance.now() - start;
      // Once the clock moves, give requestVideoFrameCallback 600 ms more to report.
      var settled = r.advancing != null && (r.rvfc != null || performance.now() - sb.keydownAt - r.advancing > 600);
      var playerGone = r.videoElement != null && !document.querySelector(".player-shell") && waited > 3000;
      if (settled || playerGone || waited > timeoutMs) {
        r.timedOut = r.advancing == null;
        if (!r.delivery && v) r.delivery = delivery(v);
        resolve(JSON.stringify(r)); return;
      }
      requestAnimationFrame(tick);
    })();
  }); };
  // A seek: from the key press to playback moving again after the stream jumped. The jump is
  // latched when it is seen (the video seeking, or its clock running more than a second ahead
  // of the time between two frames), so buffering after a short skip can't hide it.
  var SEEK_SETTLE_MS = 1500;
  sb.watchSeek = function (timeoutMs) { return new Promise(function (resolve) {
    var start = performance.now(); var v0 = video(); var from = v0 ? v0.currentTime : 0; var src0 = v0 ? v0.currentSrc : ""; var r = {}; var base = null;
    var moved = false; var lastTime = from; var lastAt = start; var lastSrc = src0;
    function at() { return sb.keydownAt == null ? null : Math.round(performance.now() - sb.keydownAt); }
    (function tick() {
      var v = video(); var now = performance.now();
      if (v && sb.keydownAt != null) {
        // A new stream (a replan) may count its clock from another origin, so it counts as moved.
        if (v !== v0 || v.currentSrc !== src0 || v.seeking || v.currentTime - lastTime - (now - lastAt) / 1000 > 1) moved = true;
        // A new stream after the resume (a replan) is a further interruption: follow it as a step.
        if (r.resumed != null && v.currentSrc !== lastSrc) { r.resumed = null; base = null; r.steps = (r.steps || 0) + 1; }
        lastSrc = v.currentSrc;
        if (r.started == null && moved) r.started = at();
        // Resumed: the clock running on from the frame before, as for the first frame (watchPlay).
        if (r.started != null && moved && !v.seeking && !v.paused && v.readyState >= 3) {
          if (base != null && r.resumed == null && v.currentTime > base + 0.01 && v.currentTime < base + 1) { r.resumed = at(); var barNow = barAt(); r.jump = v.currentSrc !== src0 && sb.keyBar != null && barNow != null ? Math.round(barNow - sb.keyBar) : Math.round(v.currentTime - (sb.keyVideoTime != null ? sb.keyVideoTime : from)); r.delivery = delivery(v); }
          base = v.currentTime;
        } else {
          base = null;
          // The player seeks again when a skip landed well short (#351): follow it to where it ends.
          if (r.resumed != null && v.seeking) { r.resumed = null; r.steps = (r.steps || 0) + 1; }
        }
        if (r.resumed != null && at() - r.resumed > SEEK_SETTLE_MS) { resolve(JSON.stringify(r)); return; }
      }
      if (v) { lastTime = v.currentTime; lastAt = now; }
      // The deadline is for resuming; a resume just before it still gets its settling time.
      if (performance.now() - start > timeoutMs + (r.resumed != null ? SEEK_SETTLE_MS : 0)) { r.timedOut = r.resumed == null; resolve(JSON.stringify(r)); return; }
      requestAnimationFrame(tick);
    })();
  }); };
  // The display's frame interval: the median gap between frames while nothing happens.
  sb.frameInterval = function () { return new Promise(function (resolve) {
    var times = [];
    (function tick(now) { times.push(now); if (times.length < 40) requestAnimationFrame(tick); else {
      var gaps = []; for (var i = 1; i < times.length; i++) gaps.push(times[i] - times[i - 1]);
      gaps.sort(function (a, b) { return a - b; }); resolve(gaps[Math.floor(gaps.length / 2)]);
    } })(performance.now());
  }); };
  // Frames drawn while a key is held, counted from the start to 500 ms after the last focus move
  // (a hold that reaches the end of Home or of a row would otherwise count idle frames). Only moves
  // while the key is down count: letting go builds the row focus stopped on and moves focus from
  // its stand-in to its card, and counting that move stretched the window over the idle wait
  // before it, which halved the figure whenever the last row wasn't built yet (#582).
  sb.recordFrames = function (durationMs, interval, holdMs) { return new Promise(function (resolve) {
    var times = []; var tasks = 0; var moves = 0; var lastMove = 0; var observer = null; var running = true; var t0 = performance.now();
    function onFocus() { var now = performance.now(); if (holdMs && now - t0 > holdMs) return; moves++; lastMove = now; }
    document.addEventListener("focusin", onFocus, true);
    try { observer = new PerformanceObserver(function (list) { list.getEntries().forEach(function (e) { tasks += e.duration; }); }); observer.observe({ entryTypes: ["longtask"] }); } catch (e) { observer = null; }
    requestAnimationFrame(function tick(now) { times.push(now); if (running) requestAnimationFrame(tick); });
    setTimeout(function () {
      running = false; document.removeEventListener("focusin", onFocus, true); if (observer) observer.disconnect();
      var end = moves ? lastMove + 500 : Infinity;
      times = times.filter(function (t) { return t <= end; });
      var gaps = []; var dropped = 0; var over50 = 0;
      for (var i = 1; i < times.length; i++) { var g = times[i] - times[i - 1]; gaps.push(g); dropped += Math.max(0, Math.round(g / interval) - 1); if (g > 50) over50++; }
      gaps.sort(function (a, b) { return a - b; });
      var seconds = (times.length > 1 ? times[times.length - 1] - times[0] : durationMs) / 1000;
      resolve(JSON.stringify({ frames: times.length, seconds: seconds, dropped: dropped, droppedPerSecond: dropped / seconds, worstGap: gaps.length ? gaps[gaps.length - 1] : 0, p90Gap: gaps.length ? gaps[Math.floor(gaps.length * 0.9)] : 0, over50: over50, longTasks: tasks, moves: moves, sinceStart: performance.now() - t0 }));
    }, durationMs);
  }); };
  // Synthetic keys, for --synthetic-keys and for held keys on a TV.
  sb.key = function (type, key, code, repeat) {
    var target = document.activeElement || document.body;
    target.dispatchEvent(new KeyboardEvent(type, { key: key, keyCode: code, which: code, repeat: !!repeat, bubbles: true, cancelable: true }));
    return true;
  };
  // The first card of Home's first row, if it is mounted (rows far from focus have no cards).
  sb.focusFirstCard = function () { var rail = document.querySelector(".home-rails .media-rail"); var wrap = rail && rail.querySelector(".media-card-wrap"); var card = wrap && wrap.querySelector(".media-card"); if (card) card.focus(); return !!card; };
  // The focused Home card's row and position in it, or null.
  sb.cardPosition = function () {
    var a = active(); var wrap = a && a.closest && a.closest(".home-screen .media-card-wrap"); var rail = wrap && wrap.closest(".media-rail");
    if (!wrap || !rail) return null;
    return JSON.stringify({ row: Array.prototype.indexOf.call(rail.parentElement.children, rail), slot: Array.prototype.indexOf.call(wrap.parentElement.children, wrap) });
  };
  return "installed";
})()`;

// ---------------------------------------------------------------------------------------------
// Keys

const KEYS = {
  up: ["ArrowUp", "ArrowUp", 38], down: ["ArrowDown", "ArrowDown", 40], left: ["ArrowLeft", "ArrowLeft", 37], right: ["ArrowRight", "ArrowRight", 39],
  ok: ["Enter", "Enter", 13], back: ["Escape", "Escape", 27], forward: ["MediaFastForward", "MediaFastForward", 417]
};

let tv;

async function keyEvent(type, name, repeat = false, synthetic = options.synthetic) {
  const [key, code, keyCode] = KEYS[name];
  if (synthetic) return tv.evaluate(`window.__speedBudget.key(${JSON.stringify(type === "keyUp" ? "keyup" : "keydown")}, ${JSON.stringify(key)}, ${keyCode}, ${repeat})`);
  return tv.send("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, autoRepeat: repeat });
}

async function press(name) {
  await keyEvent("keyDown", name);
  await sleep(40);
  await keyEvent("keyUp", name);
}

/** Keys sent every options.repeat ms with Input.dispatchKeyEvent on webOS 22 lose their replies
 * after a few repeats and stall the inspector connection (2026-12-20), so on a TV held keys are
 * dispatched inside the page. Single presses still go through Input. */
const HOLD_SYNTHETIC = options.synthetic || ON_TV;

/** Hold a key: a first keydown, repeats every options.repeat ms, then keyup. Paced by the clock, not by replies. */
async function hold(name, ms) {
  // Each send's failure is caught as it is made (an unhandled one would end the process before
  // the report), and the first is thrown once key-up has been tried.
  const failures = [];
  const send = (type, key, repeat = false) => keyEvent(type, key, repeat, HOLD_SYNTHETIC).catch(error => { failures.push(error); });
  const sent = [send("keyDown", name)];
  const started = Date.now();
  for (let n = 1; n * options.repeat < ms; n++) {
    const wait = started + n * options.repeat - Date.now();
    if (wait > 0) await sleep(wait);
    sent.push(send("keyDown", name, true));
  }
  await sleep(Math.max(0, started + ms - Date.now()));
  sent.push(send("keyUp", name));
  await Promise.all(sent);
  if (failures.length) throw failures[0];
}

/** A watcher started before a key press: marked handled now, so a press that fails first can't leave it rejecting unhandled. */
const watch = promise => { promise.catch(() => {}); return promise; };
const json = async (expression, timeoutMs) => JSON.parse(await tv.evaluate(expression, { await: true, timeoutMs }));
const until = (name, timeoutMs = 15000) => watch(json(`window.__speedBudget.until(${JSON.stringify(name)}, ${timeoutMs})`, timeoutMs + 1000));
const is = name => tv.evaluate(`window.__speedBudget.is.${name}()`);
const arm = () => tv.evaluate("window.__speedBudget.arm()");
const cardPosition = async () => { const text = await tv.evaluate("window.__speedBudget.cardPosition()"); return text ? JSON.parse(text) : null; };

async function install() {
  await tv.evaluate(PAGE_HELPERS);
}

/** Back until Home is on screen. Never presses Back on Home itself: there it leaves the app. */
async function goHome() {
  for (let i = 0; i < 6 && !(await is("homeScreen")); i++) {
    await press("back");
    await sleep(1500);
  }
  if (!(await is("homeScreen"))) throw new Error("Couldn't get back to Home. Open Home on the app and run again.");
  if (!(await is("home"))) await firstCard();
  await sleep(800);
}

/**
 * Focus the first card of Home's first row. Rows far from focus have no cards mounted, so from
 * further along it walks there first: Up from a card below the first row (never from the first
 * row, above which is the top menu), Left along the first row.
 */
async function firstCard() {
  for (let i = 0; i < 60; i++) {
    if (await tv.evaluate("window.__speedBudget.focusFirstCard()")) { await sleep(700); return; }
    const position = await cardPosition();
    if (!position) break;
    await press(position.row > 0 ? "up" : "left");
    await sleep(300);
  }
  throw new Error("Couldn't put focus on the first card on Home.");
}

/** Focus the Home card at row:col with key presses, from the first card. */
async function focusCard(spec) {
  const [row, col] = spec.split(":").map(Number);
  await goHome();
  await firstCard();
  await sleep(700);
  for (let i = 0; i < row; i++) { await press("down"); await sleep(450); }
  for (let i = 0; i < col; i++) { await press("right"); await sleep(450); }
  await sleep(500);
  // Focus stops at the end of a short row or the last row, so check it reached the card asked for.
  const position = (await is("home")) ? await cardPosition() : null;
  if (!position || position.row !== row || position.slot !== col) throw new Error(`Card ${spec} isn't a card on Home${position ? ` (focus stopped on ${position.row}:${position.slot})` : ""}.`);
}

// ---------------------------------------------------------------------------------------------
// Steps

const results = { launch: [], details: [], back: [], play: [], memory: [], frames: { down: [], right: [] } };
const notes = [];
/** A failed measurement: noted, and the run exits with 1 once the other steps have run and the report is written. */
const failed = note => { notes.push(note); exitCode = 1; };

function runAres(argv) {
  return new Promise(resolve => execFile("ares-launch", argv, { timeout: 60000 }, (error, out, err) => resolve({ error, output: (out || "") + (err || "") })));
}

async function launchOnce(run) {
  await tv.evaluate("window.__speedBudgetOld = true");
  if (ON_TV) {
    tv.close();
    await runAres(["--device", DEVICE, "--close", APP]);
    await sleep(2500);
    const started = await runAres(["--device", DEVICE, APP]);
    if (started.error) throw new Error(`ares-launch failed. Check WEBOS_DEVICE (${DEVICE}) with ares-setup-device.`);
    tv = await connect();
  } else {
    await tv.send("Page.reload", { ignoreCache: false });
  }
  // Wait for the new page, then for Home's rows on screen and the splash gone (keys reach the app).
  const deadline = Date.now() + 45000;
  let timeline = null;
  let state = null;
  let waits = 0;
  while (Date.now() < deadline) {
    await sleep(300);
    // On a TV, look the page up again now and then, in case the first lookup found the old one.
    if (ON_TV && !state && ++waits % 20 === 0) { tv.close(); try { tv = await connect(); } catch { /* try again */ } }
    try {
      const text = await tv.evaluate(`(function () { if (window.__speedBudgetOld || !window.__bootSplashLog) return null;
        var names = window.__bootSplashLog.map(function (e) { return e[0]; });
        var nav = performance.getEntriesByType && performance.getEntriesByType("navigation")[0];
        return JSON.stringify({ log: window.__bootSplashLog, frames: window.__bootSplashFrames, now: performance.now(), dcl: nav ? Math.round(nav.domContentLoadedEventEnd) : null,
          splash: !!document.getElementById("boot-splash"), done: names.indexOf("splash-gone") >= 0 && names.indexOf("home-rows") >= 0 }); })()`);
      state = text ? JSON.parse(text) : null;
    } catch (error) {
      log("waiting for the page:", error.message);
      // The first connection can catch the old page as it closes: find the page again.
      if (/connection is closed|connection closed/.test(error.message)) { try { tv = await connect(); } catch { /* try again */ } }
      continue;
    }
    if (!state) continue;
    if (state.done) { timeline = state; break; }
    // The splash is gone (or never played: no saved session) and Home's rows haven't shown for
    // a while: the app opened somewhere else.
    if (!state.splash && state.now > 15000 && !state.log.some(entry => entry[0] === "home-rows")) break;
  }
  await install();
  if (!timeline && state && !state.splash && !state.log.some(entry => entry[0] === "lift")) throw new Error("The app started with no saved session (the splash was dropped at once). Sign in, choose a profile, open Home and run again.");
  if (!timeline && state && !state.splash) throw new Error("The app didn't show Home's rows (it opened another screen, such as the profile picker). Open Home and run again.");
  if (!timeline) throw new Error("The launch didn't show Home's rows within 45 s.");
  const at = name => { const entry = timeline.log.find(e => e[0] === name); return entry ? entry[1] : null; };
  const usable = Math.max(at("splash-gone") ?? 0, at("home-rows"));
  const row = { run, usable, dcl: timeline.dcl, appStart: at("app-start"), lift: at("lift"), splashGone: at("splash-gone"), homeRows: at("home-rows"), steps: Object.fromEntries(timeline.log), frames: timeline.frames };
  log(`launch ${run}:`, JSON.stringify(row));
  results.launch.push(row);
  await sleep(ON_TV ? 4000 : 1500); // let the background screen preload (4 s after launch) settle
}

async function detailsOnce(run) {
  await focusCard(options.details);
  await arm();
  const waiting = until("details", 20000);
  await press("ok");
  const opened = await waiting;
  if (!opened.ok) throw new Error("OK on the Home card didn't open its page within 20 s.");
  const kind = await tv.evaluate("window.__speedBudget.pageKind()");
  results.details.push({ run, ms: Math.round(opened.ms), page: kind });
  log(`details ${run}: ${Math.round(opened.ms)} ms (${kind})`);
  await sleep(1500);
  await arm();
  const back = until("home", 15000);
  await press("back");
  const home = await back;
  if (home.ok) results.back.push({ run, ms: Math.round(home.ms) });
  else failed(`Back from the title's page didn't return focus to a Home card (run ${run}).`);
  await sleep(1000);
}

/** Seconds from the playhead to the end of the title, or null when its length is unknown. */
const secondsLeft = () => tv.evaluate("(function () { var s = document.querySelector('.player-shell [role=slider][aria-valuemax]'); var max = s ? Number(s.getAttribute('aria-valuemax')) : NaN; var now = s ? Number(s.getAttribute('aria-valuenow')) : NaN; if (isFinite(max) && max > 0 && isFinite(now)) return max - now; var v = document.querySelector('.player-shell video') || document.querySelector('video'); return v && isFinite(v.duration) ? v.duration - v.currentTime : null; })()");

async function playOnce(spec, run) {
  await focusCard(spec);
  await arm();
  const opening = until("details", 20000);
  await press("ok");
  if (!(await opening).ok) throw new Error(`OK on card ${spec} didn't open its page.`);
  const page = await tv.evaluate("window.__speedBudget.pageKind()");
  await sleep(3000); // the page reads its playback details; Play waits for them
  await arm();
  const watching = watch(json("window.__speedBudget.watchPlay(45000)", 46000));
  let row = null;
  let failure = null;
  try {
    await press("ok");
    const play = await watching;
    const firstFrame = play.rvfc ?? play.advancing;
    row = { card: spec, run, page, delivery: play.delivery?.kind ?? "unknown", audioOnly: Boolean(play.delivery?.audioOnly), firstFrame, firstFrameSource: play.rvfc != null ? "rvfc" : play.advancing != null ? "clock" : null, playing: play.playing ?? null, advancing: play.advancing ?? null, error: play.error ?? null, timedOut: Boolean(play.timedOut), seeks: [] };
    log(`play ${spec}:`, JSON.stringify(play));
    if (play.timedOut || play.error != null) failed(`Card ${spec}: playback ${play.error != null ? `failed (media error ${play.error})` : "didn't start within 45 s"}.`);
    else {
      for (let i = 0; i < options.seeks; i++) {
        // Checked before each wait as well as each skip: nothing plays to the end, and a skip
        // towards the end would mark the title watched or open Up Next.
        // The seek bar first: it has the title's length from its details, where the TV's own HLS
        // player reports Infinity for a playlist Silo is still writing (#365).
        const left = await secondsLeft();
        if (left == null || left < 180) { notes.push(`Card ${spec}: seeks skipped, ${left == null ? "the stream's length is unknown" : "under 3 minutes are left"}.`); break; }
        await sleep(3000);
        await arm();
        const seeking = watch(json("window.__speedBudget.watchSeek(20000)", 23000));
        await press("forward");
        const seek = await seeking;
        log(`seek ${i + 1}:`, JSON.stringify(seek));
        if (seek.timedOut) { failed(`Card ${spec}: a seek didn't resume within 20 s.`); break; }
        row.seeks.push({ ms: seek.resumed, jump: seek.jump, steps: seek.steps ?? 0, delivery: seek.delivery?.kind ?? "unknown" });
      }
    }
    // A soak plays on for a while, stopping short of the end as the skips do.
    if (options.soak && !row.timedOut && row.error == null) {
      const until = Date.now() + options.watch * 1000;
      while (Date.now() < until) {
        const left = await secondsLeft();
        // Room for the wait below, so the last three minutes never play.
        if (left != null && left < 195) { notes.push(`Card ${spec}: stopped early, near its last 3 minutes.`); break; }
        await sleep(Math.min(5000, Math.max(0, until - Date.now())));
      }
    }
  } catch (error) {
    failure = error;
  }
  if (row) results.play.push(row);
  // Stop, whatever happened above: Back until the player has closed (Back can first dismiss a
  // prompt). A failure here doesn't replace one from playback.
  try {
    for (let i = 0; i < 4 && (await is("player")); i++) { await press("back"); await sleep(1500); }
    if (await is("player")) throw new Error("The player didn't close after Back.");
  } catch (error) {
    const stop = `Stopping playback failed (${error.message}): stop it on the TV.`;
    failure = failure ? new Error(`${failure.message} ${stop}`) : new Error(stop);
  }
  if (failure) throw failure;
  await sleep(1000);
}

async function framesOnce(run) {
  await goHome();
  await firstCard();
  await sleep(1200);
  const interval = await tv.evaluate("window.__speedBudget.frameInterval()", { await: true });
  for (const [name, key] of [["down", "down"], ["right", "right"]]) {
    await firstCard();
    await sleep(1500);
    if (name === "right") {
      // A row long enough to hold Right along: --row, or the first with at least 10 cards.
      const counts = await tv.evaluate("Array.prototype.map.call(document.querySelectorAll('.home-rails .media-rail'), function (rail) { return rail.querySelectorAll('.media-card-wrap').length; })");
      const row = options.row ?? Math.max(0, counts.findIndex(count => count >= 10));
      if (run === 1) log(`holding Right along row ${row} (${counts[row] ?? 0} cards)`);
      results.frames.rightRow = row;
      for (let i = 0; i < row; i++) { await press("down"); await sleep(450); }
      await sleep(1200);
    }
    const from = await cardPosition();
    const recording = watch(json(`window.__speedBudget.recordFrames(${options.hold + 400}, ${interval}, ${options.hold})`, options.hold + 5000));
    await hold(key, options.hold);
    const frames = await recording;
    const to = await cardPosition();
    frames.interval = interval;
    frames.from = from ? `${from.row}:${from.slot}` : null;
    frames.to = to ? `${to.row}:${to.slot}` : null;
    // Focus moved but no focus event fired: the page wasn't focused, so nothing was drawn (#582).
    if (!frames.moves && frames.from !== frames.to) throw new Error(`Holding ${name}: focus moved without a focus event, so the page wasn't focused and the run measured nothing. Is another app or a TV menu in front?`);
    results.frames[name].push({ run, ...round(frames) });
    log(`hold ${name} ${run}:`, JSON.stringify(round(frames)));
    await sleep(800);
  }
  await firstCard();
}

/**
 * What the page holds on Home, after a forced garbage collection: anything that climbs from one
 * sample to the next is being kept. `page` is the page's start time: a new one means the app was
 * closed or reloaded in between.
 */
async function sampleMemory(round) {
  await goHome();
  await firstCard(); // the same place each time: Home comes back to the card just played
  await sleep(3000);
  await tv.send("HeapProfiler.collectGarbage", {}, 60000);
  await sleep(500);
  const { metrics } = await tv.send("Performance.getMetrics");
  const metric = name => metrics.find(m => m.name === name)?.value ?? null;
  const row = { round, minutes: Math.round((Date.now() - soakStart) / 6000) / 10, heapMb: Math.round(metric("JSHeapUsedSize") / 104857.6) / 10, nodes: metric("Nodes"), listeners: metric("JSEventListeners"), documents: metric("Documents"), onPage: await tv.evaluate("document.querySelectorAll('*').length"), page: await tv.evaluate("Math.round(performance.timeOrigin)") };
  results.memory.push(row);
  console.error(`speed-budget: round ${round}, ${row.minutes} min: heap ${row.heapMb} MB, ${row.nodes} nodes (${row.onPage} elements on the page), ${row.listeners} listeners`);
  return row;
}

let soakStart = 0;
async function soak() {
  soakStart = Date.now();
  await tv.send("Performance.enable");
  const first = await sampleMemory(0);
  await framesOnce(1);
  let page = first.page;
  for (let run = 1; Date.now() - soakStart < options.soak * 60000; run++) {
    await detailsOnce(run);
    await playOnce(options.play[(run - 1) % options.play.length], run);
    const row = await sampleMemory(run);
    if (row.page !== page) { failed(`The app was closed or reloaded during round ${run}.`); page = row.page; }
  }
  await framesOnce(2);
}

function round(object) {
  const out = {};
  for (const [key, value] of Object.entries(object)) out[key] = typeof value === "number" ? Math.round(value * 10) / 10 : value;
  return out;
}

// ---------------------------------------------------------------------------------------------
// Report

const median = values => { const list = values.filter(v => typeof v === "number").sort((a, b) => a - b); if (!list.length) return null; const mid = Math.floor(list.length / 2); return list.length % 2 ? list[mid] : Math.round((list[mid - 1] + list[mid]) / 2 * 10) / 10; };

function summary() {
  const video = results.play.filter(p => !p.audioOnly);
  const plays = kind => video.filter(p => p.delivery === kind && p.firstFrame != null);
  const seeks = kind => video.flatMap(p => p.seeks).filter(s => s.delivery === kind && s.ms != null);
  const rows = [
    ["launch", "Cold launch to a usable Home (ms since navigation)", results.launch.map(r => r.usable)],
    ["details", "OK on a Home card to its page drawn", results.details.map(r => r.ms)],
    ["back", "Back from that page to a focused Home card", results.back.map(r => r.ms)],
    ["playDirect", "OK on Play to the first frame, direct play", plays("direct").map(p => p.firstFrame)],
    ["playHls", "OK on Play to the first frame, HLS", plays("hls").map(p => p.firstFrame)],
    ["seekDirect", "Skip forward to playback moving again, direct play", seeks("direct").map(s => s.ms)],
    ["seekHls", "Skip forward to playback moving again, HLS", seeks("hls").map(s => s.ms)],
    ["holdDown", "Holding Down on Home: dropped frames per second", results.frames.down.map(f => f.droppedPerSecond)],
    ["holdRight", "Holding Right along a row: dropped frames per second", results.frames.right.map(f => f.droppedPerSecond)]
  ];
  const audio = results.play.filter(p => p.audioOnly && p.firstFrame != null);
  if (audio.length) rows.push(["playAudio", "OK on Play to playback moving, a file with no video", audio.map(p => p.firstFrame)]);
  const other = video.filter(p => p.firstFrame != null && p.delivery !== "direct" && p.delivery !== "hls");
  if (other.length) rows.push(["playOther", "OK on Play to the first frame, delivery not recognised", other.map(p => p.firstFrame)]);
  return rows.filter(([, , values]) => values.length).map(([key, label, values]) => ({ key, label, values, median: median(values), budget: BUDGETS[key] ?? null }));
}

function table(rows, previous) {
  const header = ["Measure", "Runs", "Median", ...(previous ? ["Last"] : []), "Budget", ""];
  const lines = rows.map(row => {
    const last = previous?.summary?.find(r => r.key === row.key)?.median;
    const verdict = row.budget == null || row.median == null ? "" : row.median <= row.budget ? "ok" : "MISS";
    return [row.label, row.values.join(", "), String(row.median ?? "-"), ...(previous ? [last == null ? "-" : String(last)] : []), row.budget == null ? "TBD" : String(row.budget), verdict];
  });
  const widths = header.map((h, i) => Math.max(h.length, ...lines.map(l => l[i].length)));
  const format = cells => "| " + cells.map((c, i) => c.padEnd(widths[i])).join(" | ") + " |";
  return [format(header), "| " + widths.map(w => "-".repeat(w)).join(" | ") + " |", ...lines.map(format)].join("\n");
}

// ---------------------------------------------------------------------------------------------
// Main

let exitCode = 0;
try {
  const previous = options.compare ? JSON.parse(readFileSync(options.compare, "utf8")) : null;
  tv = await connect();
  await install();
  const build = await tv.evaluate("window.__hopperBuild ? JSON.stringify(window.__hopperBuild) : null");
  const agent = await tv.evaluate("navigator.userAgent");
  const chrome = /Chrome\/(\d+)/.exec(agent)?.[1] ?? "?";
  const webos = /Web0S|webOS/i.test(agent);
  if (!build) notes.push("The app didn't report its build (older than this script?): the version is unknown.");
  if (await is("player")) throw new Error("A title is playing. Stop it, open Home and run again.");
  console.error(`speed-budget: ${ON_TV ? "TV" : "desktop Chrome"}, Chrome ${chrome}${webos ? ", webOS" : ""}, build ${build ? JSON.parse(build).version : "unknown"}`);

  const step = async (name, label, fn) => {
    if (name && !wants(name)) return;
    console.error(`speed-budget: ${label}`);
    try { await fn(); }
    catch (error) { notes.push(`${label}: ${error.message}`); exitCode = 1; console.error(`speed-budget: ${label} stopped: ${error.message}`); try { await install(); } catch { /* page gone */ } }
  };
  if (options.soak) {
    await step(null, `a ${options.soak}-minute session`, soak);
  } else {
  await step("launch", "cold launches", async () => {
    await goHome(); // the app reopens its last screen, so leave it on Home
    for (let run = 1; run <= options.runs; run++) await launchOnce(run);
  });
  await step("details", "opening a title from Home", async () => { for (let run = 1; run <= options.runs; run++) await detailsOnce(run); });
  await step("play", "playback start and seeks", async () => { let run = 0; for (const spec of options.play) await playOnce(spec, ++run); await goHome(); });
  await step("frames", "held keys on Home", async () => { for (let run = 1; run <= options.runs; run++) await framesOnce(run); });
  }

  const rows = summary();
  const report = {
    tool: "speed-budget",
    format: 1,
    date: new Date().toISOString(),
    build: build ? JSON.parse(build) : null,
    device: { target: ON_TV ? "tv" : "desktop", webos, chrome: Number(chrome) || null },
    settings: { runs: options.runs, details: options.details, play: options.play, seeks: options.seeks, holdMs: options.hold, repeatMs: options.repeat, ...(options.soak ? { soakMinutes: options.soak, watchSeconds: options.watch } : {}), keys: options.synthetic ? "synthetic" : HOLD_SYNTHETIC ? "input; held keys synthetic" : "input" },
    summary: rows,
    results,
    notes
  };
  console.log(`\nSpeed budgets, build ${report.build?.version ?? "unknown"}${report.build?.commit ? ` (${report.build.commit})` : ""}, ${report.date.slice(0, 10)}, ${ON_TV ? "TV" : "desktop"}, Chrome ${chrome}${webos ? " (webOS)" : ""}\n`);
  console.log(table(rows, previous));
  // Held keys sent another way (Input before #254, in the page on a TV since) don't compare.
  if (previous && (previous.settings?.keys ?? "unknown") !== report.settings.keys) console.log(`\nThe compared report sent keys as "${previous.settings?.keys ?? "unknown"}", this run as "${report.settings.keys}": its held-key rows are not comparable.`);
  if (results.play.length) {
    console.log("\nPlays:");
    for (const p of results.play) console.log(`  card ${p.card}: ${p.delivery}${p.audioOnly ? " (audio only)" : ""}, first frame ${p.firstFrame ?? "-"} ms (${p.firstFrameSource ?? "not seen"}), playing event ${p.playing ?? "-"} ms, seeks ${p.seeks.map(s => `${s.ms} ms (${s.jump >= 0 ? "+" : ""}${s.jump} s${s.steps ? `, ${s.steps} more seek${s.steps > 1 ? "s" : ""}` : ""})`).join(", ") || "-"}`);
  }
  if (results.memory.length) {
    console.log("\nOn Home after each round (after a garbage collection):");
    for (const m of results.memory) console.log(`  round ${m.round}, ${m.minutes} min: heap ${m.heapMb} MB, ${m.nodes} nodes (${m.onPage} elements on the page), ${m.listeners} listeners, ${m.documents} documents`);
  }
  if (results.frames.down.length || results.frames.right.length) {
    console.log("\nHeld keys (counted to 500 ms after the last move; row:position):");
    for (const name of ["down", "right"]) for (const f of results.frames[name]) console.log(`  ${name} ${f.run}: ${f.frames} frames in ${f.seconds} s, ${f.dropped} dropped, worst ${f.worstGap}, ${f.over50} over 50, long tasks ${f.longTasks} ms, ${f.moves} moves (card ${f.from} to ${f.to})`);
  }
  if (notes.length) { console.log("\nNotes:"); for (const note of notes) console.log(`  - ${note}`); }
  if (rows.some(row => row.budget != null && row.median != null && row.median > row.budget) && exitCode === 0) exitCode = 2;
  const text = JSON.stringify(report, null, 2);
  if (options.out) { writeFileSync(options.out, text + "\n"); console.log(`\nJSON written to ${options.out}`); }
  else console.log(`\n${text}`);
} catch (error) {
  console.error(`speed-budget: ${error.message}`);
  exitCode = 1;
} finally {
  tv?.close();
}
setTimeout(() => process.exit(exitCode), 200);
