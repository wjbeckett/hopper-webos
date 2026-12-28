"use strict";
// Report a Problem's log share (#733): while the viewer has the share open on the TV, a phone on
// the same network can download one plain-text document (the log and diagnostics) from
// http://<tv address>:<port>/<code>. The app hands the document over in parts, then opens the
// share as a Luna subscription; the share closes when the app closes it, cancels the subscription
// (the app quits), after 10 minutes, or after enough requests.
//
// The document is kept in memory only and dropped when the share closes. The code is 128 random
// bits from crypto.randomBytes. Every other path, method or peer gets a bare 404. No CORS headers,
// nothing else served. Node 12 safe: no optional chaining, no nullish coalescing.
var http = require("http");
var crypto = require("crypto");
var os = require("os");
var control = require("./control");

var FIRST_PORT = 52830; // clear of the phone remote's 52817..52826
var LAST_PORT = 52839;
var MAX_DOCUMENT_BYTES = 4 * 1024 * 1024;
var MAX_DOWNLOADS = 5;
var MAX_REQUESTS = 50;
var OPEN_MS = 10 * 60 * 1000;
var LOAD_MS = 60 * 1000; // loaded parts that are never opened are dropped after this
var MAX_CONNECTIONS = 8; // the service's sockets are shared with pairing and the phone remote

/** The TV's private IPv4 addresses, for the address the app shows. */
function lanAddresses() {
  var found = [];
  var ifaces = os.networkInterfaces();
  Object.keys(ifaces).forEach(function (name) {
    (ifaces[name] || []).forEach(function (entry) {
      if (entry.family === "IPv4" && !entry.internal && control.isLocalPeer(entry.address) && found.indexOf(entry.address) < 0) found.push(entry.address);
    });
  });
  return found;
}

/** A build number or version for the file name: letters, digits, dots and dashes only. */
function fileLabel(build) {
  var cleaned = String(build || "").replace(/[^A-Za-z0-9.-]/g, "").slice(0, 40);
  return cleaned || "unknown";
}

function sameCode(given, code) {
  var a = Buffer.from(String(given), "utf8");
  var b = Buffer.from(String(code), "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * options: { onClosed(reason) } is told when an open share closes by itself: "expired",
 * "requests" (the request or download limit) or "error". Tests may pass `http` and `timers`.
 */
function createLogShare(options) {
  var httpModule = options.http || http;
  var timers = options.timers || { setTimeout: setTimeout, clearTimeout: clearTimeout };
  var parts = [];
  var size = 0;
  var share = null; // { code, build, document, downloads, requests, server, sockets, timer }
  var generation = 0;
  var loadTimer = null;

  function dropParts() {
    parts = [];
    size = 0;
    if (loadTimer) { timers.clearTimeout(loadTimer); loadTimer = null; }
  }

  function notFound(res) {
    res.writeHead(404, { "Content-Length": "0", "Connection": "close" });
    res.end();
  }

  function close(reason) {
    generation += 1;
    dropParts();
    var closing = share;
    share = null;
    if (!closing) return;
    closing.document = null;
    if (closing.timer) timers.clearTimeout(closing.timer);
    if (closing.server) { try { closing.server.close(); } catch (e) { /* closed */ } }
    closing.sockets.forEach(function (socket) { try { socket.destroy(); } catch (e) { /* closed */ } });
    if (reason && options.onClosed) options.onClosed(reason);
  }

  function handle(req, res) {
    var current = share;
    if (!current || !current.document) { notFound(res); return; }
    current.requests += 1;
    var peer = req.socket ? req.socket.remoteAddress : "";
    var path = String(req.url || "").split("?")[0];
    var spent = current.requests >= MAX_REQUESTS;
    if (req.method === "GET" && control.isLocalPeer(peer) && path.charAt(0) === "/" && sameCode(path.slice(1), current.code)) {
      current.downloads += 1;
      // The last download allowed closes the share once it has gone out.
      if (spent || current.downloads >= MAX_DOWNLOADS) res.on("finish", function () { if (share === current) close("requests"); });
      res.writeHead(200, {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": "attachment; filename=\"hopper-log-" + fileLabel(current.build) + ".txt\"",
        "Content-Length": String(current.document.length),
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Connection": "close"
      });
      res.end(current.document);
      return;
    }
    notFound(res);
    if (spent) close("requests");
  }

  function listen(port, done) {
    var candidate = httpModule.createServer(handle);
    // Idle connections that never send a request mustn't use up the shared service's sockets.
    candidate.maxConnections = MAX_CONNECTIONS;
    candidate.headersTimeout = 10000;
    candidate.keepAliveTimeout = 1000;
    if (candidate.setTimeout) candidate.setTimeout(15000);
    candidate.once("error", function (e) {
      if (e.code === "EADDRINUSE" && port !== 0) listen(port < LAST_PORT ? port + 1 : 0, done);
      else done(e);
    });
    candidate.listen(port, "0.0.0.0", function () {
      // The retry above is for listening only; later errors go to the handler open() adds.
      candidate.removeAllListeners("error");
      done(null, candidate);
    });
  }

  return {
    /** One part of the document; part 0 starts a new one. False once it is over the size cap. */
    load: function (text, part) {
      if (part === 0) dropParts();
      var bytes = Buffer.from(String(text || ""), "utf8");
      if (size + bytes.length > MAX_DOCUMENT_BYTES) { dropParts(); return false; }
      parts.push(bytes);
      size += bytes.length;
      // Parts that are never opened don't stay in memory.
      if (!loadTimer) loadTimer = timers.setTimeout(function () { loadTimer = null; parts = []; size = 0; }, LOAD_MS);
      return true;
    },
    /** Serves the loaded document. done(err, { port, code, addresses }). */
    open: function (build, done) {
      if (!size) { done(new Error("no_document")); return; }
      var document = Buffer.concat(parts);
      close("");
      var mine = generation;
      listen(FIRST_PORT, function (err, server) {
        if (err) { done(err); return; }
        if (mine !== generation) { try { server.close(); } catch (e) { /* closed */ } done(new Error("closed")); return; }
        var current = {
          code: crypto.randomBytes(16).toString("hex"), build: build, document: document,
          downloads: 0, requests: 0, server: server, sockets: [], timer: null
        };
        server.on("connection", function (socket) {
          current.sockets.push(socket);
          socket.on("close", function () { current.sockets = current.sockets.filter(function (s) { return s !== socket; }); });
        });
        server.on("error", function () { if (share === current) close("error"); });
        current.timer = timers.setTimeout(function () { if (share === current) close("expired"); }, OPEN_MS);
        share = current;
        done(null, { port: server.address().port, code: current.code, addresses: lanAddresses() });
      });
    },
    /** Stops serving and drops the document. */
    close: function () { close(""); },
    handle: handle,
    isOpen: function () { return !!share; }
  };
}

module.exports = {
  createLogShare: createLogShare,
  fileLabel: fileLabel,
  MAX_DOCUMENT_BYTES: MAX_DOCUMENT_BYTES,
  MAX_DOWNLOADS: MAX_DOWNLOADS,
  MAX_REQUESTS: MAX_REQUESTS,
  OPEN_MS: OPEN_MS
};
