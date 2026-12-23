import { afterEach, describe, expect, it, vi } from "vitest";
import { audioGuidanceOn, parseAudioGuidance, subscribeAudioGuidance, watchAudioGuidance } from "./audioGuidance";

afterEach(() => vi.unstubAllGlobals());

describe("audio guidance", () => {
  it("reads only a clear answer", () => {
    expect(parseAudioGuidance({ returnValue: true, settings: { audioGuidance: "on" } })).toBe(true);
    expect(parseAudioGuidance({ returnValue: true, settings: { audioGuidance: "off" } })).toBe(false);
    expect(parseAudioGuidance({ returnValue: false, errorText: "Access denied" })).toBeNull();
    expect(parseAudioGuidance({ returnValue: true })).toBeNull();
    expect(parseAudioGuidance({ returnValue: true, settings: { audioGuidance: true } })).toBeNull();
  });

  it("follows the TV's changes, and keeps what it knows through an answer that says nothing", () => {
    let send: (reply: unknown) => void = () => undefined;
    let asked = "";
    vi.stubGlobal("PalmServiceBridge", class {
      onservicecallback: ((raw: string) => void) | null = null;
      call(_uri: string, parameters: string) {
        asked = parameters;
        send = reply => this.onservicecallback?.(JSON.stringify(reply));
      }
      cancel() {}
    });
    const heard = vi.fn();
    const unsubscribe = subscribeAudioGuidance(heard);
    const stop = watchAudioGuidance();
    expect(JSON.parse(asked)).toEqual({ category: "option", keys: ["audioGuidance"], subscribe: true });
    expect(audioGuidanceOn()).toBe(false);
    send({ returnValue: true, settings: { audioGuidance: "on" } });
    send({ returnValue: false });
    expect(audioGuidanceOn()).toBe(true);
    send({ returnValue: true, settings: { audioGuidance: "off" } });
    expect(audioGuidanceOn()).toBe(false);
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
    unsubscribe();
  });
});
