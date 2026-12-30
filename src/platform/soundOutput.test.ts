import { afterEach, describe, expect, it, vi } from "vitest";
import { readSoundOutput } from "./soundOutput";

/** What an OLED65C1PTB (webOS 6.5.3) answered with a soundbar on eARC. */
const settings = (soundOutput = "external_arc", soundOutputDigital = "passThrough") => ({ returnValue: true, settings: { soundOutputDigital, soundOutput } });
const earc = {
  returnValue: true, connectionDepth: "depth_1", earcATMOS: true, arcProfile: "",
  advancedEarcCapability: [
    { audioCodingType: "DD", maxChannelNumber: 6 }, { audioCodingType: "DD+", maxChannelNumber: 8 }, { audioCodingType: "MAT2PCM", maxChannelNumber: 8 },
    { audioCodingType: "TrueHD", maxChannelNumber: 8 }, { audioCodingType: "PCM", maxChannelNumber: 8 }, { audioCodingType: "PCM", maxChannelNumber: 2 }
  ],
  mpeg4AACLC: false, arcActivation: "eARC", earcCapability: ["DD", "DD+", "TrueHD", "MAT2PCM", "PCM"]
};
const both = [{ codec: "eac3", maxChannels: 8 }, { codec: "ac3", maxChannels: 6 }];

describe("readSoundOutput (#464)", () => {
  it("reads a soundbar on eARC, E-AC-3 first", () => {
    const read = readSoundOutput(settings(), earc);
    expect(read.dolby).toEqual(both);
    expect(read.truehd).toBe(8);
    expect(read.label).toBe("HDMI eARC, Pass Through");
    expect(read.detail).toBe("external_arc, digital passThrough; dolby eac3/ac3; truehd 8ch; eARC, takes DD 6ch DD+ 8ch MAT2PCM 8ch TrueHD 8ch PCM 8ch");
  });

  it("claims TrueHD only on eARC with Pass Through or Auto and six channels or more (#756)", () => {
    expect(readSoundOutput(settings("external_arc", "auto"), earc).truehd).toBe(8);
    expect(readSoundOutput(settings("external_arc", "pcm"), earc).truehd).toBe(0);
    expect(readSoundOutput(settings("external_arc", "pcm"), earc).detail).toContain("truehd not claimed");
    expect(readSoundOutput(settings(), { returnValue: true, arcActivation: "ARC", advancedEarcCapability: earc.advancedEarcCapability }).truehd).toBe(0);
    expect(readSoundOutput(settings(), { ...earc, advancedEarcCapability: [{ audioCodingType: "TrueHD", maxChannelNumber: 2 }] }).truehd).toBe(0);
    expect(readSoundOutput(settings(), { ...earc, advancedEarcCapability: [{ audioCodingType: "TrueHD", maxChannelNumber: 6 }] }).truehd).toBe(6);
    expect(readSoundOutput(settings(), { ...earc, advancedEarcCapability: [{ audioCodingType: "DD+", maxChannelNumber: 8 }, { audioCodingType: "DD", maxChannelNumber: 6 }] }).truehd).toBe(0);
    expect(readSoundOutput(settings(), { ...earc, advancedEarcCapability: [{ audioCodingType: "DD+", maxChannelNumber: 8 }] }).detail).toContain("truehd not claimed");
  });

  it("counts Auto as Pass Through, and nothing else", () => {
    expect(readSoundOutput(settings("external_arc", "auto"), earc).dolby).toEqual(both);
    for (const digital of ["pcm", "", "somethingNew"]) expect(readSoundOutput(settings("external_arc", digital), earc).dolby).toEqual([]);
  });

  it("claims nothing for another output, even with a soundbar's codecs still listed", () => {
    for (const output of ["tv_speaker", "external_optical", "bt_soundbar", "external_arc_sound_alive", "tv_speaker_external_arc_harmony"]) {
      expect(readSoundOutput(settings(output), earc).dolby).toEqual([]);
    }
    expect(readSoundOutput(settings("tv_speaker"), earc).label).toBe("TV speaker");
  });

  it("claims only the codecs listed with six channels or more", () => {
    const list = (advancedEarcCapability: unknown) => readSoundOutput(settings(), { ...earc, advancedEarcCapability }).dolby;
    expect(list([{ audioCodingType: "DD", maxChannelNumber: 6 }])).toEqual([{ codec: "ac3", maxChannels: 6 }]);
    expect(list([{ audioCodingType: "DD+", maxChannelNumber: 2 }, { audioCodingType: "DD", maxChannelNumber: 6 }])).toEqual([{ codec: "ac3", maxChannels: 6 }]);
    for (const bad of [undefined, null, "DD+", {}, [], [null, "DD+", 6, ["DD+"]], [{ audioCodingType: "DD+" }], [{ audioCodingType: "DD+", maxChannelNumber: "8" }], [{ audioCodingType: "DD+", maxChannelNumber: 6.5 }], [{ maxChannelNumber: 8 }]]) {
      expect(list(bad)).toEqual([]);
    }
  });

  it("claims nothing for plain ARC, or when eARC isn't active", () => {
    expect(readSoundOutput(settings(), { returnValue: true, arcActivation: "ARC", arcProfile: "ATMOS" }).dolby).toEqual([]);
    for (const arcActivation of ["ARC", "", undefined, 1]) expect(readSoundOutput(settings(), { ...earc, arcActivation }).dolby).toEqual([]);
  });

  it("claims nothing when either call is refused, lost or incomplete, and says why", () => {
    const denied = { returnValue: false, errorCode: -1, errorText: "Denied method call \"getARCState\"" };
    expect(readSoundOutput(null, earc)).toEqual({ dolby: [], truehd: 0, label: "", detail: "settings no reply" });
    expect(readSoundOutput(denied, earc).dolby).toEqual([]);
    expect(readSoundOutput(settings(), null).dolby).toEqual([]);
    expect(readSoundOutput(settings(), denied).dolby).toEqual([]);
    expect(readSoundOutput(settings(), denied).detail).toContain("arc refused: -1 Denied method call");
    const { returnValue: _returnValue, ...unmarked } = earc;
    expect(readSoundOutput(settings(), unmarked).dolby).toEqual([]);
    expect(readSoundOutput({ returnValue: true }, earc).dolby).toEqual([]);
    expect(readSoundOutput({ returnValue: true, settings: { soundOutput: "external_arc" } }, earc).dolby).toEqual([]);
    expect(readSoundOutput({ returnValue: true, settings: { soundOutput: 3, soundOutputDigital: "passThrough" } }, earc).dolby).toEqual([]);
  });
});

describe("asking the TV (#464)", () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.resetModules(); });

  /** A bridge that answers from `answers`, or never where there is none. */
  function bridge(answers: { settings?: unknown; arc?: unknown }) {
    vi.stubGlobal("PalmServiceBridge", class {
      onservicecallback: ((raw: string) => void) | null = null;
      call(uri: string) {
        const answer = uri.includes("arccontroller") ? answers.arc : answers.settings;
        if (answer) queueMicrotask(() => this.onservicecallback?.(JSON.stringify(answer)));
      }
    });
  }

  it("picks up a soundbar that was switched off", async () => {
    const answers: { settings?: unknown; arc?: unknown } = { settings: settings(), arc: earc };
    bridge(answers);
    const { soundOutput, soundOutputReady } = await import("./soundOutput");
    await soundOutputReady();
    expect(soundOutput().dolby).toEqual(both);
    answers.settings = settings("tv_speaker");
    await soundOutputReady();
    expect(soundOutput().dolby).toEqual([]);
  });

  it("waits a second at most for a TV that never answers, and claims nothing", async () => {
    vi.useFakeTimers();
    bridge({});
    const { soundOutput, soundOutputReady } = await import("./soundOutput");
    let done = false;
    void soundOutputReady().then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(990);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(20);
    expect(done).toBe(true);
    expect(soundOutput().dolby).toEqual([]);
  });

  it("asks nothing in a desktop browser", async () => {
    const { soundOutput, soundOutputReady } = await import("./soundOutput");
    await soundOutputReady();
    expect(soundOutput()).toEqual({ dolby: [], truehd: 0, label: "", detail: "not asked" });
  });
});
