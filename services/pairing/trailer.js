"use strict";
// In-app YouTube trailer loopback helper (#772). While the trailer modal is open, this serves one
// static HTML document (trailer.html) on 127.0.0.1 with an ephemeral port and a random per-session
// path. The document embeds YouTube's official IFrame Player API and receives only the video ID
// via the URL fragment, never over Luna or in HTTP requests. No LAN binding, no discovery, no
// request logging, no access to Hopper data. Node 12 safe: no optional chaining, no ??.
var http = require("http");
var crypto = require("crypto");
var fs = require("fs");
var path = require("path");

var MAX_CONNECTIONS = 8;
var MAX_REQUESTS = 30;
var OPEN_MS = 30 * 60 * 1000;
var HEADERS_TIMEOUT_MS = 10000;
var KEEP_ALIVE_TIMEOUT_MS = 1000;
var SOCKET_TIMEOUT_MS = 15000;
var HTML_PATH = path.join(__dirname, "trailer.html");

function isLoopbackPeer(address) {
  var value = String(address || "");
  return value === "127.0.0.1" || value === "::ffff:127.0.0.1" || value === "::1" || value === "";
}

function sameValue(given, expected) {
  var a = Buffer.from(String(given || ""), "utf8");
  var b = Buffer.from(String(expected || ""), "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Creates a single-active-session loopback server for trailer.html.
 * options: { onClosed(reason), http?, timers?, html?, randomPath? }.
 * Each open(sessionId, done) owns a unique listener; close(sessionId) ignores stale IDs.
 */
function createTrailerServer(options) {
  var opts = options || {};
  var httpModule = opts.http || http;
  var timers = opts.timers || { setTimeout: setTimeout, clearTimeout: clearTimeout };
  var makePath = opts.randomPath || function () { return "/" + crypto.randomBytes(16).toString("hex"); };
  var cachedHtml = opts.html ? Buffer.from(opts.html) : null;
  var current = null; // { id, port, path, server, sockets, timer, requests }
  var pendingId = null;
  var generation = 0;

  function loadHtml() {
    if (cachedHtml) return cachedHtml;
    cachedHtml = fs.readFileSync(HTML_PATH);
    return cachedHtml;
  }

  function notFound(res) {
    res.writeHead(404, { "Content-Length": "0", "Connection": "close" });
    res.end();
  }

  function destroySockets(sockets) {
    var copy = sockets.slice();
    sockets.length = 0;
    copy.forEach(function (socket) {
      try { socket.destroy(); } catch (e) { /* already closed */ }
    });
  }

  function teardown(reason, notify) {
    generation += 1;
    pendingId = null;
    var closing = current;
    current = null;
    if (!closing) return;
    if (closing.timer) { timers.clearTimeout(closing.timer); closing.timer = null; }
    if (closing.server) {
      try { closing.server.close(); } catch (e) { /* already closed */ }
      closing.server = null;
    }
    destroySockets(closing.sockets);
    if (notify && reason && opts.onClosed) opts.onClosed(reason, closing.id);
  }

  function handle(req, res) {
    var active = current;
    if (!active) { notFound(res); return; }
    active.requests += 1;
    var spent = active.requests >= MAX_REQUESTS;
    var host = req.headers && typeof req.headers.host === "string" ? req.headers.host : "";
    var expectedHost = "127.0.0.1:" + active.port;
    var reqUrl = typeof req.url === "string" ? req.url : "";
    var peer = req.socket ? req.socket.remoteAddress : "";
    if (
      req.method === "GET" &&
      isLoopbackPeer(peer) &&
      sameValue(host, expectedHost) &&
      sameValue(reqUrl, active.path)
    ) {
      var body = loadHtml();
      if (spent) res.on("finish", function () { if (current === active) teardown("requests", true); });
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Length": String(body.length),
        "Cache-Control": "no-store",
        "Referrer-Policy": "origin",
        "X-Content-Type-Options": "nosniff",
        "Connection": "close"
      });
      res.end(body);
      return;
    }
    notFound(res);
    if (spent) teardown("requests", true);
  }

  return {
    open: function (sessionId, done) {
      var id = sessionId;
      try {
        loadHtml();
      } catch (e) {
        done(new Error("page_missing"));
        return;
      }
      teardown("superseded", true);
      var mine = generation;
      pendingId = id;
      var server;
      try {
        server = httpModule.createServer(handle);
      } catch (e) {
        pendingId = null;
        done(new Error("bind_failed"));
        return;
      }
      var sockets = [];
      server.maxConnections = MAX_CONNECTIONS;
      server.headersTimeout = HEADERS_TIMEOUT_MS;
      server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;
      if (server.setTimeout) server.setTimeout(SOCKET_TIMEOUT_MS);
      server.on("connection", function (socket) {
        sockets.push(socket);
        if (socket.setTimeout) socket.setTimeout(SOCKET_TIMEOUT_MS, function () { try { socket.destroy(); } catch (e) { /* closed */ } });
        socket.on("close", function () {
          var at = sockets.indexOf(socket);
          if (at >= 0) sockets.splice(at, 1);
        });
      });
      var settled = false;
      function failBeforeListen() {
        if (settled) return;
        settled = true;
        if (pendingId === id) pendingId = null;
        try { server.close(); } catch (e) { /* closed */ }
        destroySockets(sockets);
        done(new Error("bind_failed"));
      }
      server.once("error", failBeforeListen);
      server.listen(0, "127.0.0.1", function () {
        if (settled) return;
        settled = true;
        server.removeListener("error", failBeforeListen);
        if (mine !== generation) {
          try { server.close(); } catch (e) { /* closed */ }
          destroySockets(sockets);
          done(new Error("cancelled"));
          return;
        }
        pendingId = null;
        var address = server.address();
        var port = address && typeof address.port === "number" ? address.port : 0;
        if (!port || port < 1 || port > 65535) {
          try { server.close(); } catch (e) { /* closed */ }
          destroySockets(sockets);
          done(new Error("bind_failed"));
          return;
        }
        var active = {
          id: id,
          port: port,
          path: makePath(),
          server: server,
          sockets: sockets,
          timer: null,
          requests: 0
        };
        server.on("error", function () {
          if (current === active) teardown("error", true);
        });
        active.timer = timers.setTimeout(function () {
          if (current === active) teardown("expired", true);
        }, OPEN_MS);
        current = active;
        done(null, { port: port, path: active.path });
      });
    },
    /** Closes only if `sessionId` matches the active or pending session. */
    close: function (sessionId) {
      if (sessionId !== undefined && sessionId !== null) {
        if (pendingId === sessionId) {
          generation += 1;
          pendingId = null;
          return;
        }
        if (!current || current.id !== sessionId) return;
      }
      teardown("", false);
    },
    handle: handle,
    isOpen: function () { return !!current; },
    activeId: function () { return current ? current.id : pendingId; }
  };
}

module.exports = {
  createTrailerServer: createTrailerServer,
  HTML_PATH: HTML_PATH,
  MAX_REQUESTS: MAX_REQUESTS,
  OPEN_MS: OPEN_MS
};
