// @vitest-environment node
import { createRequire } from "node:module";
import fs from "node:fs";
import http from "node:http";
import Module from "node:module";
import { describe, expect, it } from "vitest";
import { checkPairingJs } from "./webos-rules.mjs";

const require = createRequire(import.meta.url);
const { createTrailerServer, HTML_PATH, MAX_REQUESTS, OPEN_MS } = require("../services/pairing/trailer.js");

function fakeTimers() {
  const pending = [];
  return {
    pending,
    setTimeout(fn, ms) {
      const timer = { fn, ms };
      pending.push(timer);
      return timer;
    },
    clearTimeout(timer) {
      const at = pending.indexOf(timer);
      if (at >= 0) pending.splice(at, 1);
    },
    fire() {
      pending.splice(0).forEach(timer => timer.fn());
    }
  };
}

function fakeHttp() {
  const listened = [];
  const servers = [];
  const pendingCallbacks = [];
  return {
    listened,
    servers,
    pendingCallbacks,
    createServer() {
      const listeners = {};
      const server = {
        closed: false,
        once(name, fn) { listeners[name] = fn; },
        on(name, fn) { listeners[name] = fn; },
        removeListener(name) { delete listeners[name]; },
        listen(port, host, ready) {
          listened.push({ port, host });
          pendingCallbacks.push({ server, ready, port: 49152 + listened.length });
        },
        address() {
          const entry = pendingCallbacks.find(item => item.server === server);
          return { port: entry ? entry.port : 49152 };
        },
        close() { this.closed = true; },
        emitError(err) { if (listeners.error) listeners.error(err); }
      };
      servers.push(server);
      return server;
    },
    flushNext() {
      const next = pendingCallbacks.shift();
      if (next) next.ready();
      return next;
    }
  };
}

function callHandle(trailer, { method = "GET", url, host, peer = "127.0.0.1" }) {
  const response = { status: 0, headers: {}, body: null, finish: null };
  trailer.handle(
    { method, url, headers: host === undefined ? {} : { host }, socket: { remoteAddress: peer } },
    {
      writeHead(status, headers) { response.status = status; response.headers = headers; },
      end(body) { response.body = body === undefined ? null : body; if (response.finish) response.finish(); },
      on(name, fn) { if (name === "finish") response.finish = fn; }
    }
  );
  return response;
}

function httpGet(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path, method: "GET", headers }, res => {
      const chunks = [];
      res.on("data", chunk => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end();
  });
}

describe("in-app trailer loopback service (#772)", () => {
  it("bundles trailer.html next to trailer.js and keeps Node 12 syntax", () => {
    expect(fs.existsSync(HTML_PATH)).toBe(true);
    const html = fs.readFileSync(HTML_PATH, "utf8");
    expect(html).toContain('<meta name="referrer" content="origin">');
    expect(html).toContain("https://www.youtube.com/iframe_api");
    expect(html).toContain("origin: location.origin");
    expect(html).toContain("event.source !== parentWin");
    expect(html).toContain('data.command === "play"');
    expect(html).toContain('data.command === "pause"');
    expect(checkPairingJs(fs.readFileSync(new URL("../services/pairing/trailer.js", import.meta.url), "utf8"), "services/pairing/trailer.js")).toEqual([]);
    expect(checkPairingJs(fs.readFileSync(new URL("../services/pairing/service.js", import.meta.url), "utf8"), "services/pairing/service.js")).toEqual([]);
  });

  it("binds only to 127.0.0.1 on port 0 and serves fixed HTML for the exact path and Host", async () => {
    const closed = [];
    const trailer = createTrailerServer({ onClosed: (reason, id) => closed.push({ reason, id }) });
    const opened = await new Promise((resolve, reject) => {
      trailer.open(1, (err, value) => err ? reject(err) : resolve(value));
    });
    try {
      expect(opened.port).toBeGreaterThan(0);
      expect(opened.path).toMatch(/^\/[0-9a-f]{32}$/);

      const ok = await httpGet(opened.port, opened.path);
      expect(ok.status).toBe(200);
      expect(ok.headers["content-type"]).toBe("text/html; charset=utf-8");
      expect(ok.headers["cache-control"]).toBe("no-store");
      expect(ok.headers["referrer-policy"]).toBe("origin");
      expect(ok.headers["x-content-type-options"]).toBe("nosniff");
      expect(ok.headers["access-control-allow-origin"]).toBeUndefined();
      expect(ok.body).toContain("onYouTubeIframeAPIReady");

      for (const [path, headers] of [
        ["/", {}],
        ["/favicon.ico", {}],
        [`${opened.path}/`, {}],
        [`${opened.path}?x=1`, {}],
        [opened.path.slice(0, -1), {}],
        [opened.path, { host: `localhost:${opened.port}` }],
        [opened.path, { host: `127.0.0.1:${opened.port + 1}` }],
        [opened.path, { host: "192.168.1.50:8080" }]
      ]) {
        const res = await httpGet(opened.port, path, headers);
        expect(res.status, `${path} ${JSON.stringify(headers)}`).toBe(404);
        expect(res.body).toBe("");
      }
    } finally {
      trailer.close(1);
    }

    // Confirm the port actually closed.
    await expect(httpGet(opened.port, opened.path)).rejects.toThrow();
    expect(trailer.isOpen()).toBe(false);
    expect(closed).toEqual([]);
  });

  it("rejects non-GET methods, missing Host and non-loopback peers", () => {
    const httpMock = fakeHttp();
    const trailer = createTrailerServer({ http: httpMock, timers: fakeTimers(), html: "<!doctype html><title>t</title>" });
    let opened;
    trailer.open(1, (_err, value) => { opened = value; });
    httpMock.flushNext();
    expect(httpMock.listened).toEqual([{ port: 0, host: "127.0.0.1" }]);
    const host = `127.0.0.1:${opened.port}`;
    expect(callHandle(trailer, { method: "POST", url: opened.path, host }).status).toBe(404);
    expect(callHandle(trailer, { method: "HEAD", url: opened.path, host }).status).toBe(404);
    expect(callHandle(trailer, { method: "OPTIONS", url: opened.path, host }).status).toBe(404);
    expect(callHandle(trailer, { url: opened.path, host: undefined }).status).toBe(404);
    expect(callHandle(trailer, { url: opened.path, host, peer: "192.168.1.25" }).status).toBe(404);
    expect(callHandle(trailer, { url: opened.path, host }).status).toBe(200);
  });

  it("handles cancellation before listen completes and ignores stale close IDs", () => {
    const httpMock = fakeHttp();
    const timers = fakeTimers();
    const trailer = createTrailerServer({ http: httpMock, timers, html: "<!doctype html>" });

    let firstErr;
    trailer.open(1, err => { firstErr = err; });
    trailer.close(1);
    httpMock.flushNext();
    expect(firstErr?.message).toBe("cancelled");
    expect(httpMock.servers[0].closed).toBe(true);
    expect(trailer.isOpen()).toBe(false);

    // Open session 2, then send a stale close for session 1.
    let second;
    trailer.open(2, (_err, value) => { second = value; });
    httpMock.flushNext();
    expect(second.port).toBeGreaterThan(0);
    trailer.close(1);
    expect(trailer.isOpen()).toBe(true);
    expect(trailer.activeId()).toBe(2);

    // Reopening session 3 supersedes session 2 and closes its server.
    const events = [];
    const httpMock2 = fakeHttp();
    const trailer2 = createTrailerServer({
      http: httpMock2,
      timers: fakeTimers(),
      html: "<!doctype html>",
      onClosed: (reason, id) => events.push({ reason, id })
    });
    trailer2.open(10, () => {});
    httpMock2.flushNext();
    let opened11;
    trailer2.open(11, (_err, value) => { opened11 = value; });
    httpMock2.flushNext();
    expect(events).toEqual([{ reason: "superseded", id: 10 }]);
    expect(httpMock2.servers[0].closed).toBe(true);
    expect(httpMock2.servers[1].closed).toBe(false);
    expect(opened11.port).toBeGreaterThan(0);
    expect(trailer2.activeId()).toBe(11);
    trailer2.close(10);
    expect(trailer2.isOpen()).toBe(true);
    trailer2.close(11);
    expect(httpMock2.servers[1].closed).toBe(true);
    expect(trailer2.isOpen()).toBe(false);

    trailer.close(2);
    expect(httpMock.servers[1].closed).toBe(true);
    expect(trailer.isOpen()).toBe(false);
  });

  it("closes on expiry and after too many requests", () => {
    const httpMock = fakeHttp();
    const timers = fakeTimers();
    const closed = [];
    const trailer = createTrailerServer({
      http: httpMock,
      timers,
      html: "<!doctype html>",
      onClosed: (reason, id) => closed.push({ reason, id })
    });
    let opened;
    trailer.open(7, (_err, value) => { opened = value; });
    httpMock.flushNext();
    expect(timers.pending[0].ms).toBe(OPEN_MS);
    timers.fire();
    expect(closed).toEqual([{ reason: "expired", id: 7 }]);
    expect(trailer.isOpen()).toBe(false);

    const httpMock2 = fakeHttp();
    const timers2 = fakeTimers();
    const closed2 = [];
    const trailer2 = createTrailerServer({
      http: httpMock2,
      timers: timers2,
      html: "<!doctype html>",
      onClosed: (reason, id) => closed2.push({ reason, id })
    });
    trailer2.open(8, (_err, value) => { opened = value; });
    httpMock2.flushNext();
    for (let i = 0; i < MAX_REQUESTS; i++) callHandle(trailer2, { url: "/bad", host: `127.0.0.1:${opened.port}` });
    expect(closed2).toEqual([{ reason: "requests", id: 8 }]);
    expect(trailer2.isOpen()).toBe(false);
  });

  it("ships the trailer helper in release packages: package-webos.sh strips nothing and no release switch exists", () => {
    const script = fs.readFileSync(new URL("./package-webos.sh", import.meta.url), "utf8");
    expect(script).not.toMatch(/trailer/i);
    expect(script).not.toContain("hopperRelease");
    expect(script).not.toMatch(/rm "\$PAIRING_DIR/);
    expect(script).toContain('ares-package -o release dist "$PAIRING_DIR"');
    expect(fs.existsSync(new URL("../services/pairing/trailer.js", import.meta.url))).toBe(true);
    expect(fs.existsSync(new URL("../services/pairing/trailer.html", import.meta.url))).toBe(true);
    expect(fs.readFileSync(new URL("../services/pairing/service.js", import.meta.url), "utf8")).not.toContain("hopperRelease");
  });

  it("registers trailerOpen as subscription-only and protects new sessions from stale cancels", async () => {
    const methods = {};
    const servicePath = require.resolve("../services/pairing/service.js");
    const trailerPath = require.resolve("../services/pairing/trailer.js");
    const originalLoad = Module._load;
    delete require.cache[servicePath];
    delete require.cache[trailerPath];
    Module._load = function (request, parent, isMain) {
      if (request === "webos-service") {
        return function MockService() {
          this.register = (name, handler, cancel) => { methods[name] = { handler, cancel }; };
        };
      }
      return originalLoad.call(this, request, parent, isMain);
    };
    try {
      require(servicePath);
    } finally {
      Module._load = originalLoad;
    }

    expect(methods.trailerOpen).toBeTruthy();
    const nonSubReplies = [];
    methods.trailerOpen.handler({ isSubscription: false, respond: payload => nonSubReplies.push(payload) });
    expect(nonSubReplies).toEqual([{ returnValue: false, errorText: "subscribe is required" }]);

    const firstReplies = [];
    const firstMsg = { isSubscription: true, uniqueToken: "tok-1", payload: { videoId: "ignored" }, respond: payload => firstReplies.push(payload) };
    const opened1 = new Promise(resolve => {
      firstMsg.respond = payload => {
        firstReplies.push(payload);
        if (payload.port) resolve(payload);
      };
    });
    methods.trailerOpen.handler(firstMsg);
    const first = await opened1;
    expect(first.returnValue).toBe(true);
    expect(first.port).toBeGreaterThan(0);
    expect(first.path).toMatch(/^\/[0-9a-f]{32}$/);

    const secondReplies = [];
    const opened2 = new Promise(resolve => {
      methods.trailerOpen.handler({
        isSubscription: true,
        uniqueToken: "tok-2",
        respond: payload => {
          secondReplies.push(payload);
          if (payload.port) resolve(payload);
        }
      });
    });
    const second = await opened2;
    expect(firstReplies[firstReplies.length - 1]).toEqual({ returnValue: true, closed: "superseded" });
    expect(second.port).toBeGreaterThan(0);
    // Stale cancel for tok-1 must not close tok-2's listener.
    methods.trailerOpen.cancel({ uniqueToken: "tok-1" });
    const alive = await httpGet(second.port, second.path);
    expect(alive.status).toBe(200);
    // Cancel for tok-2 closes the listener.
    methods.trailerOpen.cancel({ uniqueToken: "tok-2" });
    await expect(httpGet(second.port, second.path)).rejects.toThrow();
    await expect(httpGet(first.port, first.path)).rejects.toThrow();
  });
});
