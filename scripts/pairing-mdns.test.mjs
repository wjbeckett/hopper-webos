import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

// The TV service's mDNS question reader (CommonJS for Node 12). A packet from the network can be
// anything, so a cut-off one must be ignored rather than read past its end (#702).
const require = createRequire(import.meta.url);
const { questions } = require("../services/pairing/mdns.js");

function header(count) {
  const h = Buffer.alloc(12);
  h.writeUInt16BE(count, 4);
  return h;
}

function name(text) {
  const parts = text.split(".").map(label => {
    const b = Buffer.from(label, "utf8");
    return Buffer.concat([Buffer.from([b.length]), b]);
  });
  return Buffer.concat([...parts, Buffer.from([0])]);
}

function question(text, type) {
  const tail = Buffer.alloc(4);
  tail.writeUInt16BE(type, 0);
  tail.writeUInt16BE(1, 2);
  return Buffer.concat([name(text), tail]);
}

describe("reading mDNS questions", () => {
  it("reads a whole query", () => {
    const packet = Buffer.concat([header(2), question("_silopair-roku._tcp.local", 12), question("_Services._dns-sd._udp.local", 12)]);
    expect(questions(packet)).toEqual([
      { name: "_silopair-roku._tcp.local", type: 12 },
      { name: "_services._dns-sd._udp.local", type: 12 }
    ]);
  });

  it("reads a name that ends in a compression pointer", () => {
    const pointer = Buffer.concat([Buffer.from([4]), Buffer.from("host"), Buffer.from([0xc0, 0x0c]), Buffer.from([0, 1, 0, 1])]);
    expect(questions(Buffer.concat([header(1), pointer]))).toEqual([{ name: "host", type: 1 }]);
  });

  it("ignores a header that claims a question and has nothing after it", () => {
    expect(questions(header(1))).toEqual([]);
  });

  it("ignores a label that runs past the end", () => {
    const packet = Buffer.concat([header(1), Buffer.from([40]), Buffer.from("short")]);
    expect(questions(packet)).toEqual([]);
  });

  it("ignores a name with no terminator", () => {
    const packet = Buffer.concat([header(1), Buffer.from([5]), Buffer.from("local")]);
    expect(questions(packet)).toEqual([]);
  });

  it("ignores a question cut off inside its type and class", () => {
    const whole = Buffer.concat([header(1), question("_silopair-roku._tcp.local", 12)]);
    for (let cut = 1; cut <= 4; cut++) expect(questions(whole.subarray(0, whole.length - cut))).toEqual([]);
  });

  it("ignores a packet that claims more questions than it holds", () => {
    const packet = Buffer.concat([header(3), question("_silopair-roku._tcp.local", 12)]);
    expect(questions(packet)).toEqual([]);
  });

  it("ignores a packet shorter than a header", () => {
    expect(questions(Buffer.from([0, 0, 0, 0, 0]))).toEqual([]);
  });
});
