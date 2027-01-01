"use strict";
// Silo companion-pairing service. It advertises `_silopair-roku._tcp` while the
// app's setup screen is open, speaks the length-prefixed JSON pairing frames
// over plain TCP, and exposes received messages to the web app as an event
// queue. All protocol decisions (device login, codes) stay in the web app.
// It also carries phone remote control (SiloControl, control.js): the
// control* methods below, with events pushed to the app's subscription.
// And Report a Problem's log share (logshare.js): the logShare* methods at the end.
// And in-app YouTube trailers (trailer.js, #772): the subscription-only trailerOpen method.
// Node 12 safe: no optional chaining, no nullish coalescing.
var Service = require("webos-service");
var net = require("net");
var mdns = require("./mdns");
var control = require("./control");
var logshare = require("./logshare");

var MAX_FRAME = 1 << 20;
var HELLO_STATE = "setup";

var svc = new Service("com.hopperapp.hopper.service");

var advertiser = null;
var server = null;
var conn = null;
// Each phone's connection has a number. Its events carry it, and the app's replies name it, so
// an answer meant for one phone never reaches the next (#430).
var connections = 0;
var connId = 0;
var identity = { name: "LG webOS TV", id: "webos-tv" };
var events = [];
var seq = 0;
var lastError = "";

function emit(type, connection, message) {
  seq += 1;
  events.push({ seq: seq, type: type, connection: connection, message: message || null });
  if (events.length > 30) events.shift();
}

function writeFrame(socket, message) {
  var body = Buffer.from(JSON.stringify(Object.assign({ v: 1 }, message)), "utf8");
  var len = Buffer.alloc(4);
  len.writeUInt32BE(body.length, 0);
  socket.write(Buffer.concat([len, body]));
}

function onConnection(socket) {
  if (conn) { socket.destroy(); return; } // one phone at a time
  conn = socket;
  connections += 1;
  var id = connections;
  connId = id;
  var acc = Buffer.alloc(0);
  writeFrame(socket, {
    type: "hello", tvName: identity.name, tvDeviceId: identity.id,
    state: HELLO_STATE, supportedVersions: [1]
  });
  emit("connected", id);
  socket.on("data", function (chunk) {
    acc = Buffer.concat([acc, chunk]);
    while (acc.length >= 4) {
      var n = acc.readUInt32BE(0);
      if (n > MAX_FRAME) { socket.destroy(); return; }
      if (acc.length < 4 + n) break;
      var text = acc.toString("utf8", 4, 4 + n);
      acc = acc.slice(4 + n);
      try { emit("message", id, JSON.parse(text)); } catch (e) { /* ignore bad frame */ }
    }
  });
  socket.on("error", function () { /* closed handler reports it */ });
  socket.on("close", function () {
    if (conn === socket) conn = null;
    emit("disconnected", id);
  });
}

function stopAll() {
  if (advertiser) { advertiser.stop(); advertiser = null; }
  if (conn) { conn.destroy(); conn = null; }
  if (server) { try { server.close(); } catch (e) { /* closed */ } server = null; }
}

// start({ name, id }) -> { port }
svc.register("start", function (message) {
  var args = message.payload || {};
  stopAll();
  events = [];
  lastError = "";
  identity = { name: String(args.name || "LG webOS TV"), id: String(args.id || "webos-tv") };
  server = net.createServer(onConnection);
  server.on("error", function (e) { lastError = "tcp: " + e.message; });
  server.listen(0, function () {
    var port = server.address().port;
    advertiser = mdns.createAdvertiser({
      name: identity.name, id: identity.id, port: port, state: HELLO_STATE,
      onError: function (e) { lastError = "mdns: " + e.message; }
    });
    advertiser.start(function (err) {
      if (err) {
        lastError = "mdns: " + err.message;
        message.respond({ returnValue: false, errorText: lastError });
        return;
      }
      message.respond({ returnValue: true, port: port });
    });
  });
});

// poll({ since }) -> { events: [...], connected, error }
svc.register("poll", function (message) {
  var since = Number((message.payload || {}).since) || 0;
  message.respond({
    returnValue: true,
    events: events.filter(function (e) { return e.seq > since; }),
    connected: !!conn,
    error: lastError
  });
});

// send({ message, connection }) writes one pairing message to that phone, while it is connected.
svc.register("send", function (message) {
  var args = message.payload || {};
  var body = args.message;
  if (!conn || args.connection !== connId || !body) { message.respond({ returnValue: false, errorText: "not_connected" }); return; }
  try {
    writeFrame(conn, body);
    message.respond({ returnValue: true });
  } catch (e) {
    message.respond({ returnValue: false, errorText: e.message });
  }
});

// closeConnection({ connection }) drops that phone (when its setup session ends) but keeps advertising.
// A phone that has left the network never answers the close, and only one is served at a
// time, so the socket is destroyed if it is still open shortly after.
svc.register("closeConnection", function (message) {
  if (conn && (message.payload || {}).connection === connId) {
    var closing = conn;
    closing.end();
    setTimeout(function () { closing.destroy(); }, 2000);
  }
  message.respond({ returnValue: true });
});

svc.register("stop", function (message) {
  stopAll();
  events = [];
  message.respond({ returnValue: true });
});

// ---- Phone remote control (control.js, #155)

var controlEvents = [];
var controlSubscriber = null;

function controlEmit(event) {
  if (controlSubscriber) {
    controlSubscriber.respond({ returnValue: true, event: event });
    return;
  }
  // Kept until the app subscribes again (a reload), within reason.
  controlEvents.push(event);
  if (controlEvents.length > 100) controlEvents.shift();
}

var remote = control.createControl({ emit: controlEmit });

// controlStart({ hello, instance, id, txt }) -> { port }
svc.register("controlStart", function (message) {
  var args = message.payload || {};
  if (!args.hello || !Array.isArray(args.txt)) { message.respond({ returnValue: false, errorText: "hello and txt are required" }); return; }
  remote.start({ hello: args.hello, instance: String(args.instance || "Hopper"), id: String(args.id || "webos-tv"), txt: args.txt.map(String) }, function (err, port) {
    if (err) message.respond({ returnValue: false, errorText: err.message });
    else message.respond({ returnValue: true, port: port });
  });
});

// controlEvents({ subscribe: true }): every event from control.js, as { event }. One subscriber.
svc.register("controlEvents", function (message) {
  message.respond({ returnValue: true, subscribed: !!message.isSubscription });
  if (!message.isSubscription) return;
  controlSubscriber = message;
  var queued = controlEvents;
  controlEvents = [];
  queued.forEach(function (event) { message.respond({ returnValue: true, event: event }); });
}, function (message) {
  if (controlSubscriber && controlSubscriber.uniqueToken === message.uniqueToken) controlSubscriber = null;
});

// controlUpdate({ hello?, txt? })
svc.register("controlUpdate", function (message) {
  var args = message.payload || {};
  remote.update({ hello: args.hello || null, txt: Array.isArray(args.txt) ? args.txt.map(String) : null });
  message.respond({ returnValue: true });
});

// controlSend({ id, message }) writes one frame to a connected phone.
svc.register("controlSend", function (message) {
  var args = message.payload || {};
  var sent = !!args.message && remote.send(String(args.id), args.message);
  message.respond(sent ? { returnValue: true } : { returnValue: false, errorText: "not_connected" });
});

// controlClose({ id, reason })
svc.register("controlClose", function (message) {
  var args = message.payload || {};
  remote.close(String(args.id), String(args.reason || ""));
  message.respond({ returnValue: true });
});

svc.register("controlStop", function (message) {
  remote.stop();
  controlEvents = [];
  message.respond({ returnValue: true });
});

// ---- Report a Problem's log share (logshare.js, #733)

var shareSubscriber = null;
var logShare = logshare.createLogShare({
  onClosed: function (reason) {
    var subscriber = shareSubscriber;
    shareSubscriber = null;
    if (subscriber) subscriber.respond({ returnValue: true, closed: reason });
  }
});

// logShareLoad({ text, part }): one part of the document, part 0 first.
svc.register("logShareLoad", function (message) {
  var args = message.payload || {};
  var ok = logShare.load(args.text, Number(args.part) || 0);
  message.respond(ok ? { returnValue: true } : { returnValue: false, errorText: "too_large" });
});

// logShareOpen({ subscribe: true, build }) -> { port, code, addresses }, later { closed: reason }.
// Only as a subscription, so the share closes when the app quits and the bus cancels it.
svc.register("logShareOpen", function (message) {
  if (!message.isSubscription) { message.respond({ returnValue: false, errorText: "subscribe is required" }); return; }
  shareSubscriber = null;
  logShare.open(String((message.payload || {}).build || ""), function (err, opened) {
    if (err) { message.respond({ returnValue: false, errorText: err.message }); return; }
    shareSubscriber = message;
    message.respond({ returnValue: true, port: opened.port, code: opened.code, addresses: opened.addresses });
  });
}, function (message) {
  if (shareSubscriber && shareSubscriber.uniqueToken === message.uniqueToken) {
    shareSubscriber = null;
    logShare.close();
  }
});

// ---- In-app YouTube trailer loopback page (trailer.js, #772)

if (!require("./package.json").hopperRelease) {
  var trailer = require("./trailer");
  var trailerSubscriber = null;
  var trailerSeq = 0;
  var trailerId = null;
  var trailerServer = trailer.createTrailerServer({
    onClosed: function (reason, sessionId) {
      if (trailerId !== sessionId) return;
      var subscriber = trailerSubscriber;
      trailerSubscriber = null;
      trailerId = null;
      if (subscriber) {
        try { subscriber.respond({ returnValue: true, closed: reason }); } catch (e) { /* cancelled */ }
      }
    }
  });

  // trailerOpen({ subscribe: true }) -> { port, path }, later { closed: reason }.
  // Subscription-only, never takes a video ID, and independent of pairing, control and log share.
  svc.register("trailerOpen", function (message) {
    if (!message.isSubscription) {
      message.respond({ returnValue: false, errorText: "subscribe is required" });
      return;
    }
    trailerSeq += 1;
    var sessionId = trailerSeq;
    var token = message.uniqueToken;
    var previous = trailerSubscriber;
    trailerSubscriber = message;
    trailerId = sessionId;
    if (previous && previous.uniqueToken !== token) {
      try { previous.respond({ returnValue: true, closed: "superseded" }); } catch (e) { /* cancelled */ }
    }
    trailerServer.open(sessionId, function (err, opened) {
      if (trailerId !== sessionId || trailerSubscriber !== message) return;
      if (err) {
        trailerSubscriber = null;
        trailerId = null;
        try { message.respond({ returnValue: false, errorText: String(err.message || "bind_failed") }); } catch (e) { /* cancelled */ }
        return;
      }
      try { message.respond({ returnValue: true, port: opened.port, path: opened.path }); } catch (e) {
        trailerSubscriber = null;
        trailerId = null;
        trailerServer.close(sessionId);
      }
    });
  }, function (message) {
    if (trailerSubscriber && trailerSubscriber.uniqueToken === message.uniqueToken) {
      var closingId = trailerId;
      trailerSubscriber = null;
      trailerId = null;
      trailerServer.close(closingId);
    }
  });
}

svc.register("logShareClose", function (message) {
  shareSubscriber = null;
  logShare.close();
  message.respond({ returnValue: true });
});
