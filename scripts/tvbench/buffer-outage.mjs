// Serialized into the TV page. Keep this function self-contained and Chrome 68 compatible.
export function observeOutage(video, seconds) {
  if (!video || video.paused || video.ended || video.seeking || video.error || video.readyState < 3) {
    throw new Error("Start steady playback first.");
  }

  const intervalMs = 100;
  const stallMs = 1500;
  const events = { emptied: "reload", loadstart: "reload", error: "error", pause: "pause", ended: "end", seeking: "seek" };
  const armedAt = performance.now();
  let start;
  let recoveringAt;
  let result;
  let lastTime = video.currentTime;
  let lastMove = armedAt;

  function bufferAhead() {
    const position = video.currentTime;
    const ranges = video.buffered;
    for (let i = 0; i < ranges.length; i++) {
      if (ranges.start(i) <= position && position < ranges.end(i)) return ranges.end(i) - position;
    }
    return 0;
  }

  const round = value => Math.round(value * 1000) / 1000;

  function stop() {
    clearInterval(timer);
    for (const event of Object.keys(events)) video.removeEventListener(event, onEvent);
  }

  function finish(reason, at) {
    if (result) return;
    result = start ? {
      bufferAheadSeconds: round(start.buffer),
      continuedWallSeconds: round((Math.max(start.at, lastMove) - start.at) / 1000),
      advancedMediaSeconds: round(Math.max(0, lastTime - start.position)),
      outcome: reason,
      interruptionPhase: reason === "cutoff" ? null : recoveringAt != null && at >= recoveringAt ? "recovery-window" : "outage-window",
      recoveryMarkedAfterSeconds: recoveringAt == null ? null : round((recoveringAt - start.at) / 1000),
    } : { outcome: "interrupted-before-marker" };
    stop();
  }

  function sample() {
    const now = performance.now();
    if (!video.isConnected) return finish("video-removed", now);
    if (video.ended) return finish("end", now);
    if (video.error) return finish("error", now);
    if (video.paused) return finish("pause", now);
    if (video.seeking) return finish("seek", now);
    if (video.currentTime < lastTime) return finish("clock-reset", now);
    if (video.currentTime > lastTime) {
      lastTime = video.currentTime;
      lastMove = now;
    }
    if (now - lastMove >= stallMs) return finish("stall", lastMove);
    if (start && now - start.at >= seconds * 1000) return finish("cutoff", now);
    if (!start && now - armedAt >= 60_000) finish("cutoff", now);
  }

  function onEvent(event) {
    const reason = video.ended ? "end" : video.error ? "error" : events[event.type];
    finish(reason, performance.now());
  }

  for (const event of Object.keys(events)) video.addEventListener(event, onEvent);
  const timer = setInterval(sample, intervalMs);
  return {
    markOutage() {
      if (result || start) return false;
      sample();
      if (result) return false;
      start = { buffer: bufferAhead(), at: performance.now(), position: lastTime };
      return true;
    },
    markRecovery() {
      if (!start || result || recoveringAt != null) return false;
      recoveringAt = performance.now();
      return true;
    },
    read() { return result || null; },
    stop,
  };
}
