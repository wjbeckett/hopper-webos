import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";

// The TV service is CommonJS for Node 12. Its socket and network lookups are stood in for here,
// so the test reads the packet it would announce without sending anything.
const require = createRequire(import.meta.url);
const dgram = require("dgram");
const os = require("os");
const { createAdvertiser, questions } = require("../services/pairing/mdns.js");

let advertiser;
afterEach(() => { advertiser.stop(); });

/** The TXT strings in the first announcement of an advertiser made with `options`. */
function announcedTxt(options) {
  vi.spyOn(os, "networkInterfaces").mockReturnValue({ en0: [{ family: "IPv4", internal: false, address: "192.0.2.1" }] });
  const sent = [];
  vi.spyOn(dgram, "createSocket").mockReturnValue({
    on() {}, setMulticastTTL() {}, setMulticastInterface() {}, addMembership() {}, close() {},
    bind(_port, ready) { ready(); },
    send(packet) { sent.push(packet); }
  });
  advertiser = createAdvertiser({ name: "Living room", id: "tv-1", port: 1234, ...options });
  advertiser.start(() => undefined);
  return txtOf(sent[0]);
}

function txtOf(packet) {
  let at = 12;
  for (let record = 0; record < packet.readUInt16BE(6); record++) {
    while (packet[at] !== 0) at += 1 + packet[at];
    at += 1;
    const type = packet.readUInt16BE(at);
    const length = packet.readUInt16BE(at + 8);
    at += 10;
    if (type === 16) {
      const strings = [];
      for (let from = at; from < at + length; from += 1 + packet[from]) strings.push(packet.toString("utf8", from + 1, from + 1 + packet[from]));
      return strings;
    }
    at += length;
  }
  return null;
}

describe("reading mDNS questions", () => {
  it("a cut-off mDNS question packet is ignored instead of looping forever", () => {
    // Header claims one question, then nothing follows it.
    const headerOnly = Buffer.alloc(12);
    headerOnly.writeUInt16BE(1, 4);
    expect(questions(headerOnly)).toEqual([]);

    // Header claims one question, and the name stops mid-label.
    const midLabel = Buffer.concat([headerOnly, Buffer.from([5, 0x61, 0x62])]);
    expect(questions(midLabel)).toEqual([]);
  });
});

describe("the phone setup TXT record", () => {
  it("says a setup TV takes several accounts, with no limit (#181)", () => {
    const txt = announcedTxt({ state: "setup" });
    expect(txt).toEqual(["v=1", "name=Living room", "id=tv-1", expect.stringMatching(/^sid=.+/), "st=setup", "acct=1"]);
  });

  it("doesn't say so for a sign-in screen, which keeps one account", () => {
    const txt = announcedTxt({ state: "login", serverIdentity: "srv-1" });
    expect(txt).toContain("srv=srv-1");
    expect(txt.some(pair => pair.startsWith("acct="))).toBe(false);
  });

  it("leaves the phone remote's own record alone", () => {
    expect(announcedTxt({ service: "_silocast-roku._tcp.local", instance: "Hopper", txt: ["v=2", "id=tv-1"] })).toEqual(["v=2", "id=tv-1"]);
  });
});
