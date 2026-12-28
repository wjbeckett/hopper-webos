import { useEffect, useRef, useState } from "react";
import { saveAudioChoice } from "../api/playback";
import { autoSubtitleIndex, clearSubtitleChoice, profileSubtitleLanguage, saveSubtitleChoice, subtitlePreferencesReady } from "../api/subtitlePreference";
import { combinedSubtitleIndexes } from "../core/autoSubtitle";
import { catalogOrderTraits, subtitleDisplayOrder } from "../core/subtitleOrder";
import type { AudioTrack, FileVersion, PlaybackChoices, SubtitleTrack, WatchDetail } from "../api/playback";
import { catalogSubtitleUnplayable, editionAutoVersion, getWatchDetail, hasEditionChoices, playbackEditions, prewarmPlayback, selectPlaybackVersion } from "../api/playback";
import type { Session, SiloItem } from "../types";
import { LoadingState } from "./LoadingState";
import { audioTitleText, subtitleTitleText, trackLanguageName } from "../core/trackNames";

const VIDEO_CODECS: Record<string, string> = {
  "h.264": "H.264", h264: "H.264", avc: "AVC", hevc: "HEVC", "h.265": "H.265", h265: "H.265",
  dvh1: "HEVC", dvhe: "HEVC", av1: "AV1", vp9: "VP9", vp8: "VP8", mpeg2video: "MPEG-2", mpeg4: "MPEG-4"
};

const AUDIO_CODECS: Record<string, string> = {
  eac3: "EAC3", ec3: "EAC3", truehd: "TrueHD", ac3: "AC3", ac4: "AC4", dts: "DTS",
  "dts-hd": "DTS-HD", "dts-hd ma": "DTS-HD MA", dtshd: "DTS-HD", flac: "FLAC",
  aac: "AAC", mp3: "MP3", opus: "Opus", vorbis: "Vorbis", pcm: "PCM"
};

function videoCodecLabel(codec?: string) {
  const key = codec?.trim().toLowerCase();
  return key ? VIDEO_CODECS[key] ?? codec!.trim().toUpperCase() : undefined;
}

function audioCodecLabel(codec?: string) {
  const key = codec?.trim().toLowerCase();
  return key ? AUDIO_CODECS[key] ?? codec!.trim().toUpperCase() : undefined;
}

function displayResolution(value?: string) {
  const token = value?.trim();
  if (!token) return undefined;
  const lowered = token.toLowerCase();
  if (lowered.includes("4320") || lowered.includes("8k")) return "8K";
  if (lowered.includes("2160") || lowered === "4k" || lowered.includes("uhd")) return "4K";
  return token.toUpperCase();
}

function isDolbyVision(version: FileVersion) {
  const codec = version.codec_video?.trim().toLowerCase() ?? "";
  return codec === "dvh1" || codec === "dvhe" || codec.includes("dolby") || codec.includes("dv");
}

function isHdr(version: FileVersion) {
  return [version.resolution, version.codec_video].some(value => value?.toLowerCase().includes("hdr")) ?? false;
}

function audioLayout(track: AudioTrack) {
  const layout = track.layout?.trim().toLowerCase();
  if (layout) {
    if (layout.includes("atmos")) return "Atmos";
    if (layout.includes("7.1")) return "7.1";
    if (layout.includes("5.1")) return "5.1";
    if (layout.includes("stereo")) return "Stereo";
    return track.layout!.trim();
  }
  switch (track.channels) {
    case 1: return "Mono";
    case 2: return "Stereo";
    case 6: return "5.1";
    case 8: return "7.1";
    default: return undefined;
  }
}

/** A track title worth showing: "Commentary", not "ATSC A/52B (AC-3, E-AC-3)". */
function usefulAudioTitle(track: AudioTrack) {
  return audioTitleText(track.title?.trim() || track.embedded_title, track.language);
}

export function audioTitle(track: AudioTrack, ordinal: number) {
  return trackLanguageName(track.language) ?? usefulAudioTitle(track) ?? `Track ${ordinal + 1}`;
}

/**
 * A track's label in the player's audio picker, as Android TV builds it (`audioChoiceLabelForOrdinal`):
 * "French · EAC3 · 5.1", then a useful title that adds something, then "Default" (#264).
 */
export function audioChoiceLabel(track: AudioTrack, ordinal: number) {
  const summary = audioSummary(track, ordinal);
  const title = usefulAudioTitle(track);
  const qualifier = title && !summary.toLowerCase().includes(title.toLowerCase()) ? title : "";
  return [summary, qualifier, track.default ? "Default" : ""].filter(Boolean).join(" · ");
}

/** The track without its format, which the player's Info takes from the plan: "French", "English · Director Commentary". */
export function audioTrackName(track: AudioTrack, ordinal: number) {
  const name = audioTitle(track, ordinal);
  const title = usefulAudioTitle(track);
  return title && title !== name ? `${name} · ${title}` : name;
}

function audioSummary(track: AudioTrack, ordinal: number) {
  const tokens = [trackLanguageName(track.language), audioCodecLabel(track.codec), audioLayout(track)];
  return tokens.filter(Boolean).join(" · ") || audioTitle(track, ordinal);
}

function audioRowDetail(track: AudioTrack, ordinal: number) {
  const title = usefulAudioTitle(track);
  return [
    title && title !== audioTitle(track, ordinal) ? title : "",
    audioCodecLabel(track.codec),
    audioLayout(track),
    track.default ? "Default" : ""
  ].filter(Boolean).join(" · ");
}

export function audioValueLabel(version: FileVersion | undefined, ordinal?: number) {
  const track = version && ordinal != null ? version.audio_tracks?.[ordinal] : undefined;
  return track && ordinal != null ? audioSummary(track, ordinal) : "Auto";
}

function meaningfulSubtitleTitle(track: SubtitleTrack) {
  return subtitleTitleText({ title: track.title?.trim() || track.embedded_title, language: track.language, codec: track.codec, forced: track.forced, hearingImpaired: track.hearing_impaired });
}

function subtitleTitle(track: SubtitleTrack, ordinal: number) {
  return trackLanguageName(track.language) ?? meaningfulSubtitleTitle(track) ?? `Track ${ordinal + 1}`;
}

function subtitleRowDetail(track: SubtitleTrack) {
  return [
    meaningfulSubtitleTitle(track),
    track.codec?.trim().toUpperCase(),
    track.forced ? "Forced" : "",
    track.hearing_impaired ? "SDH" : "",
    track.default ? "Default" : "",
    track.external ? "External" : ""
  ].filter(Boolean).join(" · ");
}

export function subtitleValueLabel(version: FileVersion | undefined, index?: number, off?: boolean) {
  if (off) return "Off";
  const tracks = version?.subtitle_tracks ?? [];
  const at = index == null ? -1 : combinedSubtitleIndexes(tracks).indexOf(index);
  const track = at >= 0 ? tracks[at] : undefined;
  if (!track) return "Auto";
  let name = subtitleTitle(track, at);
  if (track.hearing_impaired && !/sdh/i.test(name)) name += " (SDH)";
  if (track.forced && !name.toLowerCase().includes("forced")) name += " (Forced)";
  return name;
}

export function versionShortLabel(version: FileVersion) {
  const tokens = [
    displayResolution(version.resolution),
    videoCodecLabel(version.codec_video),
    isDolbyVision(version) ? "DV" : isHdr(version) ? "HDR" : undefined,
    audioCodecLabel(version.codec_audio)
  ];
  return tokens.filter(Boolean).join(" · ") || `File ${version.file_id}`;
}

/**
 * A version's bitrate as shown on its row (#704). Silo keeps a file's bitrate in kbps, but older
 * rows hold bits per second; like the server (`NormalizeBitrateKbps`), a figure over 10,000,000 is
 * read as bits per second.
 */
export function versionBitrateLabel(bitrate?: number) {
  if (!bitrate || bitrate <= 0) return "";
  const kbps = bitrate > 10_000_000 ? bitrate / 1000 : bitrate;
  return `${(kbps / 1000).toFixed(1)} Mbps`;
}

export function versionValueLabel(version: FileVersion | undefined, selectedFileId?: number) {
  const detail = version ? versionShortLabel(version) : "Auto";
  return selectedFileId == null ? (version ? `Auto: ${detail}` : "Auto") : detail;
}

/** What Auto will start with, as Android TV's summary writes it ("Auto · English", "Auto · None"). */
export function autoSubtitleLabel(version: FileVersion | undefined, index: number | undefined) {
  if (index == null) return "Auto";
  return `Auto · ${index < 0 ? "None" : subtitleValueLabel(version, index)}`;
}

export function choiceSummary(session: Session, detail: WatchDetail | null, choices: PlaybackChoices) {
  const current = detail ? selectPlaybackVersion(detail, choices) : undefined;
  const automatic = choices.subtitleIndex == null && !choices.subtitleOff;
  return {
    version: versionValueLabel(current, choices.fileId),
    audio: audioValueLabel(current, choices.audioIndex),
    subtitles: automatic
      ? autoSubtitleLabel(current, detail && current ? autoSubtitleIndex(session, detail, current, choices.audioIndex) : undefined)
      : subtitleValueLabel(current, choices.subtitleIndex, choices.subtitleOff)
  };
}

/** `refresh`: a change reads the detail again (#165), keeping the current one on screen meanwhile. */
export function useWatchDetail(session: Session, item: SiloItem | undefined, refresh = 0) {
  const [detail, setDetail] = useState<WatchDetail | null>(null);
  const id = item?.Id;
  const shownId = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!item) { shownId.current = undefined; setDetail(null); return; }
    let alive = true;
    if (shownId.current !== item.Id) setDetail(null);
    shownId.current = item.Id;
    // Fresh read on open (resume position may have moved); the player then reuses this response.
    getWatchDetail(session, item, { fresh: true }).then(next => { if (alive) setDetail(next); }).catch(() => undefined);
    // Play is likely next: settle the installation id and load the HLS module now.
    prewarmPlayback(session);
    return () => { alive = false; };
  }, [session, id, refresh]);
  return detail;
}

const summaryLabels = ["VERSION", "AUDIO", "SUBTITLES"] as const;

export function PlaybackSummary({ session, detail, choices }: { session: Session; detail: WatchDetail | null; choices: PlaybackChoices }) {
  // Retain the last rendered values while the next episode's detail resolves,
  // so the row neither collapses nor reflows (mirrors Android's
  // TvPlaybackSummary, which keeps the previous presentation during the
  // transition). Skeleton bars show only before the first value arrives.
  const lastValues = useRef<[string, string, string] | null>(null);
  const summary = choiceSummary(session, detail, choices);
  const values: [string, string, string] | null = detail ? [summary.version, summary.audio, summary.subtitles] : null;
  if (values) lastValues.current = values;
  const shown = values ?? lastValues.current;
  return (
    <div className="playback-summary">
      {summaryLabels.map((label, at) => (
        <span key={label}>
          <em>{label}</em>
          {shown ? shown[at] : <i className="playback-summary-loading" aria-hidden="true" />}
        </span>
      ))}
    </div>
  );
}

export function PlaybackOptionsDialog({ session, detail, choices, onChange, onClose }: {
  session: Session;
  detail: WatchDetail | null;
  choices: PlaybackChoices;
  onChange: (next: PlaybackChoices | ((current: PlaybackChoices) => PlaybackChoices)) => void;
  onClose: () => void;
}) {
  const firstRef = useRef<HTMLButtonElement>(null);
  // The pages pass a new onClose each time they draw, and a pick makes them draw, so nothing here
  // may run again when it changes: focus would go back to the first row (#695).
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  // The first row takes focus once: on opening, or when the rows arrive if they were still loading.
  const loaded = detail != null;
  useEffect(() => {
    if (loaded) requestAnimationFrame(() => firstRef.current?.focus());
  }, [loaded]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!["Escape", "Backspace", "Back", "GoBack", "BrowserBack"].includes(event.key) && event.keyCode !== 461 && event.keyCode !== 10009) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      closeRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const versions = detail?.versions ?? [];
  const editions = playbackEditions(versions, detail?.playback_variants);
  const scoped = hasEditionChoices(editions);
  // The file shown and played: a pin, else Auto within the picked, last-played or opening edition (#197).
  const active = detail ? selectPlaybackVersion(detail, choices) : undefined;
  const edition = scoped && active ? editions.find(entry => entry.fileIds.includes(active.file_id)) : undefined;
  // Version lists the current edition's files only; the Edition rows switch between cuts.
  const rowsFor = edition ? edition.versions : versions;
  const seriesKey = detail?.series_id ?? detail?.content_id;
  const audioTracks = active?.audio_tracks ?? [];
  const subtitleTracks = active?.subtitle_tracks ?? [];
  const selectionIndexes = combinedSubtitleIndexes(subtitleTracks);
  // The preferred language's tracks first (#547), by the language this title resolves to once the
  // profile's settings are known: a pick made here saves a new one, and the rows mustn't move under
  // focus. Until then the language may still change.
  const [preferencesKnown, setPreferencesKnown] = useState(false);
  useEffect(() => {
    let alive = true;
    void subtitlePreferencesReady(session).then(() => { if (alive) setPreferencesKnown(true); });
    return () => { alive = false; };
  }, [session]);
  const orderLanguage = useRef<string | null | undefined>(undefined);
  const resolvedLanguage = detail ? profileSubtitleLanguage(session, detail) : null;
  if (orderLanguage.current === undefined && detail && preferencesKnown) orderLanguage.current = resolvedLanguage;
  const subtitleOrder = subtitleDisplayOrder(subtitleTracks.map(catalogOrderTraits), orderLanguage.current === undefined ? resolvedLanguage : orderLanguage.current);

  function apply(next: PlaybackChoices) {
    if (seriesKey) {
      const target = versions.find(version => version.file_id === (next.fileId ?? active?.file_id));
      if (next.audioIndex !== choices.audioIndex && next.audioIndex != null) {
        const track = target?.audio_tracks?.[next.audioIndex];
        if (track) void saveAudioChoice(session, seriesKey, track, next.audioIndex).catch(() => undefined);
      }
    }
    onChange(next);
  }

  /**
   * A subtitle row's pick, remembered for the series or movie. Only these rows save one: another
   * version clears the pick here without touching what is remembered. Auto forgets it even when
   * Auto is already ticked, because it may be showing a track remembered from an earlier visit.
   */
  function pickSubtitle(pick: Pick<PlaybackChoices, "subtitleIndex" | "subtitleOff">) {
    if (seriesKey) {
      // subtitleIndex is the selection index; the row it came from is found through it.
      const track = pick.subtitleIndex == null ? undefined : subtitleTracks[selectionIndexes.indexOf(pick.subtitleIndex)];
      const saved = pick.subtitleOff ? saveSubtitleChoice(session, seriesKey, undefined, -1)
        : track && pick.subtitleIndex != null ? saveSubtitleChoice(session, seriesKey, track, pick.subtitleIndex)
        : clearSubtitleChoice(session, seriesKey);
      // Not saved: the earlier choice stands again, so the summary behind this has to be drawn again.
      void saved.catch(() => onChange(current => ({ ...current })));
    }
    onChange({ ...choices, ...pick });
  }

  let first = true;
  /** `disabled`: shown in its place but never focused or chosen (a subtitle the server can't show). */
  const row = (selected: boolean, title: string, detailLine: string, onPick: () => void, key: string, disabled = false) => {
    const ref = first && !disabled ? firstRef : undefined;
    if (!disabled) first = false;
    return (
      <button key={key} ref={ref} type="button" data-tv-focusable="true" disabled={disabled} className={`browse-panel-row ${selected ? "selected" : ""}`} onClick={onPick}>
        <span className="browse-panel-check">{selected ? "✓" : ""}</span>
        <span className="browse-panel-row-copy">
          <span>{title}</span>
          {detailLine ? <small>{detailLine}</small> : null}
        </span>
      </button>
    );
  };

  return (
    <div className="details-more-scrim" data-modal="true" onClick={onClose}>
      <div className="details-more playback-options" role="dialog" aria-label="Playback Options" onClick={event => event.stopPropagation()}>
        <h2>Playback Options</h2>
        {!detail ? <LoadingState label="Loading" /> : (
          <>
            {edition ? (
              <>
                <div className="browse-panel-section-heading">EDITION</div>
                {editions.map(entry => {
                  const auto = editionAutoVersion(entry);
                  // A new cut starts on Auto, with its own tracks.
                  return row(entry.id === edition.id, entry.label, auto ? versionShortLabel(auto) : "", () => apply({ ...choices, editionId: entry.id, fileId: undefined, audioIndex: undefined, subtitleIndex: undefined }), `e-${entry.id}`);
                })}
              </>
            ) : null}
            {rowsFor.length > 1 ? (
              <>
                <div className="browse-panel-section-heading">VERSION</div>
                {row(choices.fileId == null, "Auto", "Best match for this device", () => apply({ ...choices, fileId: undefined, audioIndex: undefined, subtitleIndex: undefined }), "v-auto")}
                {rowsFor.map(version => {
                  const selected = choices.fileId === version.file_id;
                  return row(selected, versionShortLabel(version), [version.container?.toUpperCase(), versionBitrateLabel(version.bitrate)].filter(Boolean).join(" · "), () => apply({ ...choices, fileId: version.file_id, audioIndex: undefined, subtitleIndex: undefined, subtitleOff: choices.subtitleOff }), `v-${version.file_id}`);
                })}
              </>
            ) : null}
            <div className="browse-panel-section-heading">AUDIO</div>
            {row(choices.audioIndex == null, "Auto", "Use your playback audio preference", () => apply({ ...choices, audioIndex: undefined }), "a-auto")}
            {audioTracks.map((track, ordinal) => row(
              choices.audioIndex === ordinal,
              audioTitle(track, ordinal),
              audioRowDetail(track, ordinal),
              () => apply({ ...choices, audioIndex: ordinal }),
              `a-${ordinal}`
            ))}
            <div className="browse-panel-section-heading">SUBTITLES</div>
            {row(choices.subtitleIndex == null && !choices.subtitleOff, "Auto", "Use your subtitle preferences", () => pickSubtitle({ subtitleIndex: undefined, subtitleOff: false }), "s-auto")}
            {row(Boolean(choices.subtitleOff), "Off", "Start without subtitles", () => pickSubtitle({ subtitleIndex: undefined, subtitleOff: true }), "s-off")}
            {subtitleOrder.map(ordinal => {
              // One the server can't show stays listed and is never picked (#167). A row sends its
              // selection index (externals first), not its place on screen, and an untitled one
              // keeps the number of its place in the file.
              const track = subtitleTracks[ordinal];
              const unplayable = catalogSubtitleUnplayable(track);
              const selection = selectionIndexes[ordinal];
              return row(
                choices.subtitleIndex === selection,
                subtitleTitle(track, ordinal),
                unplayable ? "Unsupported format" : subtitleRowDetail(track),
                () => { if (!unplayable) pickSubtitle({ subtitleIndex: selection, subtitleOff: false }); },
                `s-${ordinal}`,
                unplayable
              );
            })}
          </>
        )}
      </div>
    </div>
  );
}
