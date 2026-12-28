import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { editionAutoVersion, pickedAudioIndex, playbackEditions, preferredResolutionHeight, selectPlaybackVersion, setPreferredResolution, type FileVersion, type WatchDetail } from "./playback";

const file = (file_id: number, resolution: string, extra: Partial<FileVersion> = {}): FileVersion => ({ file_id, resolution, ...extra });
const detail = (versions: FileVersion[], user_data?: WatchDetail["user_data"]) => ({ versions, user_data });
const pick = (...args: Parameters<typeof selectPlaybackVersion>) => selectPlaybackVersion(...args)?.file_id;

describe("the file a title opens on (#197)", () => {
  // A webOS TV: the device limit is 2160p.
  beforeEach(() => { vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Web0S; Linux/SmartTV)"); });
  afterEach(() => { vi.restoreAllMocks(); });

  const standard = file(1, "1080p", { edition_key: "standard", edition_raw: "Standard" });
  const extended = file(2, "2160p", { edition_key: "extended", edition_raw: "Extended Cut", hdr: true });

  it("opens on the standard edition with no history, even when another cut is better quality", () => {
    expect(pick(detail([extended, standard]))).toBe(1);
  });

  it("prefers an unnamed edition, then a theatrical one, over any other cut", () => {
    const unnamed = file(3, "720p");
    expect(pick(detail([extended, unnamed]))).toBe(3);
    const theatrical = file(4, "1080p", { edition_key: "theatrical", edition_raw: "Theatrical" });
    const directors = file(5, "2160p", { edition_key: "directors_cut", edition_raw: "Director's Cut" });
    expect(pick(detail([directors, theatrical]))).toBe(4);
  });

  it("compares quality between cuts in the same group", () => {
    const imax = file(6, "2160p", { edition_key: "imax", edition_raw: "IMAX" });
    expect(pick(detail([extended, imax]))).toBe(2); // the same resolution; HDR wins
    const sdr1080 = file(7, "1080p", { edition_key: "imax", edition_raw: "IMAX" });
    expect(pick(detail([sdr1080, extended]))).toBe(2);
  });

  it("picks the best file inside the edition, never a file of another cut", () => {
    const standard4k = file(8, "2160p", { edition_key: "standard", edition_raw: "Standard" });
    expect(pick(detail([extended, standard, standard4k]))).toBe(8);
  });

  it("reopens on the last-played edition, by key and then by file", () => {
    expect(pick(detail([extended, standard], { last_edition_key: "extended" }))).toBe(2);
    expect(pick(detail([extended, standard], { last_file_id: 2 }))).toBe(2);
    // An empty key names the unnamed edition.
    expect(pick(detail([extended, file(3, "720p")], { last_edition_key: "" }))).toBe(3);
    // A key no edition has falls back to the file.
    expect(pick(detail([extended, standard], { last_edition_key: "gone", last_file_id: 2 }))).toBe(2);
  });

  it("uses history for the edition only: Auto picks the file within it", () => {
    const standard4k = file(8, "2160p", { edition_key: "standard", edition_raw: "Standard" });
    expect(pick(detail([extended, standard, standard4k], { last_file_id: 1 }))).toBe(8);
  });

  it("follows the viewer's edition pick over history, and a pinned file over everything", () => {
    const history = { last_edition_key: "extended" };
    expect(pick(detail([extended, standard], history), { editionId: "standard" })).toBe(1);
    expect(pick(detail([extended, standard], history), { editionId: "standard", fileId: 2 })).toBe(2);
  });

  it("finds a file a phone pinned by number in Silo's string ids (#696)", () => {
    // What /watch sends: file ids as strings. A phone's launch names the file as a number.
    const asSent = (version: FileVersion) => ({ ...version, file_id: String(version.file_id) as unknown as number });
    expect(pick(detail([asSent(standard), asSent(extended)]), { fileId: 2 })).toBe("2");
  });

  it("stays at or below the device limit, else takes the closest file above it", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Desktop");
    vi.spyOn(screen, "height", "get").mockReturnValue(1080);
    const versions = [file(10, "2160p"), file(11, "1080p"), file(12, "720p")];
    expect(pick(detail(versions))).toBe(11);
    expect(pick(detail([file(13, "4320p"), file(14, "2160p")]))).toBe(14);
  });

  it("takes a file of unknown resolution only when no resolution is known", () => {
    expect(pick(detail([file(20, ""), file(21, "720p")]))).toBe(21);
    expect(pick(detail([file(22, "")]))).toBe(22);
  });

  it("returns nothing for a title with no files", () => {
    expect(pick(detail([]))).toBeUndefined();
  });
});

describe("Version Auto capped at the profile's Resolution (#199)", () => {
  beforeEach(() => { vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Web0S; Linux/SmartTV)"); });
  afterEach(() => { setPreferredResolution(null); vi.restoreAllMocks(); });

  const uhd = file(1, "2160p", { hdr: true });
  const fullHd = file(2, "1080p");
  const hd = file(3, "720p");

  it("reads the setting's values as heights, with Auto and Original as no cap", () => {
    expect(preferredResolutionHeight("1080p")).toBe(1080);
    expect(preferredResolutionHeight("4k")).toBe(2160);
    expect(preferredResolutionHeight("2160p")).toBe(2160);
    expect(preferredResolutionHeight("auto")).toBeNull();
    expect(preferredResolutionHeight("original")).toBeNull();
    expect(preferredResolutionHeight(null)).toBeNull();
  });

  it("opens on the best file at or below the setting", () => {
    expect(pick(detail([uhd, fullHd, hd]))).toBe(1);
    setPreferredResolution("1080p");
    expect(pick(detail([uhd, fullHd, hd]))).toBe(2);
    setPreferredResolution("720p");
    expect(pick(detail([uhd, fullHd, hd]))).toBe(3);
    setPreferredResolution("auto");
    expect(pick(detail([uhd, fullHd, hd]))).toBe(1);
  });

  it("takes the closest file above the setting when none fits", () => {
    setPreferredResolution("720p");
    expect(pick(detail([uhd, fullHd]))).toBe(2);
  });

  it("never goes above the device's limit, whatever the setting", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (X11; Linux x86_64)");
    vi.spyOn(screen, "height", "get").mockReturnValue(1080);
    setPreferredResolution("2160p");
    expect(pick(detail([uhd, fullHd]))).toBe(2);
  });

  it("compares editions within the cap, and a pinned file still wins", () => {
    setPreferredResolution("1080p");
    const imax = file(4, "2160p", { edition_key: "imax", edition_raw: "IMAX" });
    const imaxHd = file(5, "1080p", { edition_key: "imax", edition_raw: "IMAX" });
    const extended = file(6, "2160p", { edition_key: "extended", edition_raw: "Extended Cut" });
    // Extended has nothing within 1080p; IMAX does.
    expect(pick(detail([extended, imax, imaxHd]))).toBe(5);
    expect(editionAutoVersion(playbackEditions([imax, imaxHd])[0])?.file_id).toBe(5);
    expect(pick(detail([uhd, fullHd]), { fileId: 1 })).toBe(1);
  });
});

describe("the audio track a start sends (#229)", () => {
  const version = { audio_tracks: [{ index: 0 }, { index: 2 }] } as unknown as Parameters<typeof pickedAudioIndex>[1];

  it("sends a track only when the viewer picked it and the file has it", () => {
    expect(pickedAudioIndex(true, version, 2)).toBe(2);
    expect(pickedAudioIndex(true, version, 1)).toBeUndefined();
    expect(pickedAudioIndex(true, version, undefined)).toBeUndefined();
  });

  it("knows a track with no index by its position, as the player does", () => {
    const unindexed = { audio_tracks: [{}, {}] } as unknown as Parameters<typeof pickedAudioIndex>[1];
    expect(pickedAudioIndex(true, unindexed, 1)).toBe(1);
    expect(pickedAudioIndex(true, unindexed, 2)).toBeUndefined();
    // An explicit index wins over position: this file has no track 1.
    expect(pickedAudioIndex(true, { audio_tracks: [{ index: 0 }, { index: 2 }] } as unknown as Parameters<typeof pickedAudioIndex>[1], 1)).toBeUndefined();
  });

  it("leaves the choice to the server when the viewer didn't pick one", () => {
    expect(pickedAudioIndex(false, version, 2)).toBeUndefined();
  });
});

describe("the server's edition and version order (#228)", () => {
  beforeEach(() => { vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Web0S; Linux/SmartTV)"); });
  afterEach(() => { vi.restoreAllMocks(); setPreferredResolution(undefined); });

  const theatrical = file(7, "1080p", { edition_key: "theatrical", edition_raw: "Theatrical" });
  const theatricalUhd = file(8, "2160p", { edition_key: "theatrical", edition_raw: "Theatrical" });
  const directors = file(3, "2160p", { edition_key: "directors_cut", edition_raw: "Director's Cut", hdr: true });
  const variant = (key: string, raw: string, ids: number[]) => ({ variant_id: key, edition_key: key, edition_raw: raw, parts: [{ part_index: 0, versions: ids.map(file_id => ({ file_id })) }] });
  const withVariants = (variants: ReturnType<typeof variant>[], user_data?: WatchDetail["user_data"]) => ({ versions: [directors, theatrical, theatricalUhd], playback_variants: variants, user_data });

  it("opens on playback_variants[0], not Hopper's own ranking", () => {
    // Hopper's own rules would pick the theatrical cut; the server recommends the director's cut.
    expect(pick(withVariants([variant("directors_cut", "Director's Cut", [3]), variant("theatrical", "Theatrical", [8, 7])]))).toBe(3);
    expect(pick(withVariants([variant("theatrical", "Theatrical", [8, 7]), variant("directors_cut", "Director's Cut", [3])]))).toBe(8);
  });

  it("keeps the server's file order inside the edition, under the cap", () => {
    // The server lists 1080p first: Auto keeps that, where Hopper's own order would take 2160p.
    expect(pick(withVariants([variant("theatrical", "Theatrical", [7, 8])]))).toBe(7);
    setPreferredResolution("1080p");
    expect(pick(withVariants([variant("theatrical", "Theatrical", [8, 7])]))).toBe(7);
  });

  it("takes the first file at the lowest resolution when none fits the cap", () => {
    setPreferredResolution("720p");
    const hd = file(9, "1080p", { edition_key: "theatrical" });
    const detail = { versions: [theatricalUhd, theatrical, hd], playback_variants: [variant("theatrical", "Theatrical", [8, 7, 9])] };
    expect(pick(detail)).toBe(7);
  });

  it("still lets the viewer's pick and history choose the edition", () => {
    const variants = [variant("directors_cut", "Director's Cut", [3]), variant("theatrical", "Theatrical", [8, 7])];
    expect(pick(withVariants(variants), { editionId: "theatrical" })).toBe(8);
    expect(pick(withVariants(variants, { last_edition_key: "theatrical" }))).toBe(8);
    expect(pick(withVariants(variants), { fileId: 7 })).toBe(7);
  });

  it("lists editions in the server's order with their labels", () => {
    const editions = playbackEditions([directors, theatrical, theatricalUhd], [variant("theatrical", "Theatrical", [8, 7]), variant("directors_cut", "Director's Cut", [3])]);
    expect(editions.map(edition => [edition.id, edition.label, edition.versions.map(version => version.file_id)])).toEqual([["theatrical", "Theatrical", [8, 7]], ["directors_cut", "Director's Cut", [3]]]);
    expect(editionAutoVersion(editions[0])?.file_id).toBe(8);
  });

  it("falls back to Hopper's own ranking when the server sends no variants", () => {
    expect(pick({ versions: [directors, theatrical] })).toBe(7);
  });
});
