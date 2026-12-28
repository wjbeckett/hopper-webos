import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

// Report a Problem's log share (#733). The TV service is CommonJS for Node 12; its HTTP server
// and timers are stood in for, so the test drives the request handler without opening a port.
const require = createRequire(import.meta.url);
const { createLogShare, fileLabel, MAX_DOCUMENT_BYTES, MAX_DOWNLOADS, MAX_REQUESTS } = require("../services/pairing/logshare.js");

function fakeHttp() {
  const listened = [];
  return {
    listened,
    createServer() {
      const handlers = {};
      return {
        once(name, handler) { handlers[name] = handler; },
        on() {},
        removeAllListeners() {},
        listen(port, host, ready) { listened.push({ port, host }); ready(); },
        address: () => ({ port: 52830 }),
        close() { this.closed = true; }
      };
    }
  };
}

function fakeTimers() {
  const pending = [];
  return {
    pending,
    setTimeout(fn, ms) { const timer = { fn, ms }; pending.push(timer); return timer; },
    clearTimeout(timer) { const at = pending.indexOf(timer); if (at >= 0) pending.splice(at, 1); },
    fire() { pending.splice(0).forEach(timer => timer.fn()); }
  };
}

function opened(text = "Hopper 1.6.0\nlog line\n", build = "812") {
  const closed = [];
  const timers = fakeTimers();
  const server = fakeHttp();
  const share = createLogShare({ http: server, timers, onClosed: reason => closed.push(reason) });
  share.load(text, 0);
  let result;
  share.open(build, (err, value) => { if (err) throw err; result = value; });
  return { share, closed, timers, server, ...result };
}

function request(share, url, { method = "GET", peer = "192.168.1.20" } = {}) {
  const response = { status: 0, headers: {}, body: null, finish: null };
  share.handle(
    { method, url, socket: { remoteAddress: peer } },
    {
      writeHead(status, headers) { response.status = status; response.headers = headers; },
      end(body) { response.body = body === undefined ? null : body; if (response.finish) response.finish(); },
      on(name, handler) { if (name === "finish") response.finish = handler; }
    }
  );
  return response;
}

describe("the log share (#733)", () => {
  it("listens on every interface, on its own port clear of the phone remote's", () => {
    const { server, port, code } = opened();
    expect(server.listened).toEqual([{ port: 52830, host: "0.0.0.0" }]);
    expect(port).toBe(52830);
    expect(code).toMatch(/^[0-9a-f]{32}$/);
  });

  it("serves the document as a text download at its code", () => {
    const { share, code } = opened("Hopper 1.6.0\nlog line\n", "812");
    const response = request(share, `/${code}`);
    expect(response.status).toBe(200);
    expect(response.body.toString("utf8")).toBe("Hopper 1.6.0\nlog line\n");
    expect(response.headers["Content-Type"]).toBe("text/plain; charset=utf-8");
    expect(response.headers["Content-Disposition"]).toBe('attachment; filename="hopper-log-812.txt"');
    expect(Object.keys(response.headers).some(name => /access-control/i.test(name))).toBe(false);
  });

  it("makes a new code each time it opens", () => {
    expect(opened().code).not.toBe(opened().code);
  });

  it("answers every other path, method and peer with a bare 404", () => {
    const { share, code } = opened();
    for (const [url, options] of [
      ["/", {}], [`/${code.slice(0, -1)}`, {}], [`/${code}x`, {}], [`/${code}/`, {}], ["/favicon.ico", {}],
      [`/${code}`, { method: "POST" }], [`/${code}`, { method: "HEAD" }], [`/${code}`, { method: "OPTIONS" }],
      [`/${code}`, { peer: "203.0.113.9" }]
    ]) {
      const response = request(share, url, options);
      expect(response.status, `${options.method || "GET"} ${url}`).toBe(404);
      expect(response.body).toBeNull();
    }
  });

  it("serves nothing before it opens or after it closes, and drops the document", () => {
    const share = createLogShare({ http: fakeHttp(), timers: fakeTimers(), onClosed() {} });
    expect(request(share, "/anything").status).toBe(404);
    const { share: open, code } = opened();
    open.close();
    expect(open.isOpen()).toBe(false);
    expect(request(open, `/${code}`).status).toBe(404);
    let error;
    open.open("1", err => { error = err; });
    expect(error.message).toBe("no_document");
  });

  it("closes itself after ten minutes", () => {
    const { share, code, timers, closed } = opened();
    expect(timers.pending[0].ms).toBe(10 * 60 * 1000);
    timers.fire();
    expect(closed).toEqual(["expired"]);
    expect(request(share, `/${code}`).status).toBe(404);
  });

  it("closes after a few downloads, once the last one is sent", () => {
    const { share, code, closed } = opened();
    for (let i = 0; i < MAX_DOWNLOADS; i++) expect(request(share, `/${code}`).status).toBe(200);
    expect(closed).toEqual(["requests"]);
    expect(request(share, `/${code}`).status).toBe(404);
  });

  it("closes after too many requests, so guessing ends", () => {
    const { share, code, closed } = opened();
    for (let i = 0; i < MAX_REQUESTS; i++) request(share, `/guess${i}`);
    expect(closed).toEqual(["requests"]);
    expect(request(share, `/${code}`).status).toBe(404);
  });

  it("refuses a document over the size cap", () => {
    const share = createLogShare({ http: fakeHttp(), timers: fakeTimers(), onClosed() {} });
    expect(share.load("a".repeat(MAX_DOCUMENT_BYTES - 1), 0)).toBe(true);
    expect(share.load("bb", 1)).toBe(false);
    let error;
    share.open("1", err => { error = err; });
    expect(error.message).toBe("no_document");
  });

  it("drops loaded parts that are never opened after a minute", () => {
    const timers = fakeTimers();
    const share = createLogShare({ http: fakeHttp(), timers, onClosed() {} });
    share.load("orphan", 0);
    expect(timers.pending[0].ms).toBe(60 * 1000);
    timers.fire();
    let error;
    share.open("1", err => { error = err; });
    expect(error.message).toBe("no_document");
  });

  it("drops loaded parts when it closes", () => {
    const share = createLogShare({ http: fakeHttp(), timers: fakeTimers(), onClosed() {} });
    share.load("orphan", 0);
    share.close();
    let error;
    share.open("1", err => { error = err; });
    expect(error.message).toBe("no_document");
  });

  it("joins the parts in order, and part 0 starts again", () => {
    const share = createLogShare({ http: fakeHttp(), timers: fakeTimers(), onClosed() {} });
    share.load("stale", 0);
    share.load("one ", 0);
    share.load("two", 1);
    let code;
    share.open("1", (_err, value) => { code = value.code; });
    expect(request(share, `/${code}`).body.toString("utf8")).toBe("one two");
  });

  it("keeps the file name to safe characters", () => {
    expect(fileLabel('7"; x=1')).toBe("7x1");
    expect(fileLabel("")).toBe("unknown");
  });
});
