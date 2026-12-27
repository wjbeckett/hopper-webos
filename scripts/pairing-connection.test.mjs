import { createRequire } from "node:module";
import { afterAll, describe, expect, it } from "vitest";

// The TV service with its Luna bus, sockets and mDNS stood in for.
const require = createRequire(import.meta.url);
const Module = require("module");
const methods = {};
let accept;
const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === "webos-service") return function () { this.register = (name, handler) => { methods[name] = handler; }; };
  if (request === "net") return { createServer: onConnection => { accept = onConnection; return { on() {}, listen(_port, ready) { ready(); }, address: () => ({ port: 1 }), close() {} }; } };
  if (request === "./mdns") return { createAdvertiser: () => ({ start: done => done(), stop() {} }) };
  if (request === "./control") return { createControl: () => ({}) };
  return load.call(this, request, ...rest);
};
require("../services/pairing/service.js");
afterAll(() => { Module._load = load; });

function call(method, payload = {}) {
  let reply;
  methods[method]({ payload, respond: value => { reply = value; } });
  return reply;
}
function phone() {
  const on = {};
  const socket = { writes: 0, ended: false, on: (name, handler) => { on[name] = handler; }, write() { this.writes += 1; }, end() { this.ended = true; }, destroy() {} };
  accept(socket);
  return { socket, leave: () => on.close() };
}

describe("replies to a phone (#430)", () => {
  it("reach only the connection they name", () => {
    call("start");
    const first = phone();
    const [connected] = call("poll").events;
    first.leave();
    const second = phone();
    const newest = call("poll").events.at(-1);
    expect(newest.connection).not.toBe(connected.connection);

    expect(call("send", { message: { type: "cancel" }, connection: connected.connection }).returnValue).toBe(false);
    call("closeConnection", { connection: connected.connection });
    // Only the hello it was greeted with.
    expect(second.socket.writes).toBe(1);
    expect(second.socket.ended).toBe(false);

    expect(call("send", { message: { type: "cancel" }, connection: newest.connection }).returnValue).toBe(true);
    call("closeConnection", { connection: newest.connection });
    expect(second.socket.ended).toBe(true);
  });
});
