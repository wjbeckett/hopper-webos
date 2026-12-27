import { describe, expect, it } from "vitest";
import { classifyPlaybackFailure, countStreamFailure, recoveryStep } from "./playbackFailure";

describe("classifyPlaybackFailure", () => {
  it("treats media errors 3 and 4 as decoder failures", () => {
    expect(classifyPlaybackFailure({ mediaErrorCode: 3 })).toEqual({ classification: "decoder_failure", message: "media error 3" });
    expect(classifyPlaybackFailure({ mediaErrorCode: 4 }).classification).toBe("decoder_failure");
    expect(classifyPlaybackFailure({ mediaErrorCode: 1 }).classification).toBe("player_failure");
  });

  it("treats hls.js buffer and parsing errors as decoder failures", () => {
    expect(classifyPlaybackFailure({ hlsDetails: "bufferAddCodecError" }).classification).toBe("decoder_failure");
    expect(classifyPlaybackFailure({ hlsDetails: "fragParsingError" }).classification).toBe("decoder_failure");
  });

  it("uses the HTTP status when the server answered with an error", () => {
    expect(classifyPlaybackFailure({ hlsDetails: "fragLoadError", httpStatus: 404 })).toEqual({ classification: "source_unavailable", message: "hls fragLoadError (HTTP 404)" });
    expect(classifyPlaybackFailure({ hlsDetails: "manifestLoadError", httpStatus: 500 }).classification).toBe("http_failure");
  });

  it("falls back to player_failure", () => {
    expect(classifyPlaybackFailure({ hlsDetails: "internalException" }).classification).toBe("player_failure");
    expect(classifyPlaybackFailure({}).classification).toBe("player_failure");
  });
});

describe("recoveryStep", () => {
  it("leaves direct play once, then ends even if Silo keeps sending the file", () => {
    expect(recoveryStep({ direct: true, directGivenUp: false, attempt: 1, dolby: false })).toBe("without_direct");
    expect(recoveryStep({ direct: true, directGivenUp: true, attempt: 1, dolby: false })).toBe("replan");
    expect(recoveryStep({ direct: true, directGivenUp: true, attempt: 2, dolby: false })).toBe("give_up");
  });

  it("tries a converted stream again once, and once more without Dolby", () => {
    expect(recoveryStep({ direct: false, directGivenUp: false, attempt: 1, dolby: false })).toBe("replan");
    expect(recoveryStep({ direct: false, directGivenUp: false, attempt: 2, dolby: false })).toBe("give_up");
    expect(recoveryStep({ direct: false, directGivenUp: false, attempt: 2, dolby: true })).toBe("without_dolby");
    expect(recoveryStep({ direct: false, directGivenUp: false, attempt: 3, dolby: true })).toBe("give_up");
  });
});

describe("countStreamFailure", () => {
  it("starts over after a minute between failures, once the stream played in between", () => {
    const failures = { count: 0, at: 0 };
    expect(countStreamFailure(failures, 1_000, false)).toBe(1);
    expect(countStreamFailure(failures, 30_000, false)).toBe(2);
    expect(countStreamFailure(failures, 95_000, false)).toBe(1);
  });

  it("keeps counting while a recovery's stream hasn't played, however slow each round is (#633)", () => {
    // A replan Silo answers after 40 s, then a stream the watch gives up on after 25 s: over a minute a round.
    const failures = { count: 0, at: 0 };
    expect(countStreamFailure(failures, 1_000, false)).toBe(1);
    expect(countStreamFailure(failures, 66_000, true)).toBe(2);
    expect(countStreamFailure(failures, 131_000, true)).toBe(3);
    expect(recoveryStep({ direct: false, directGivenUp: false, attempt: 3, dolby: true })).toBe("give_up");
  });
});
