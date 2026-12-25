/**
 * Picks made while a new stream is on its way (#567). Each replan names the plan it replaces, so a
 * second one sent before the first is answered is refused. A pick waits here instead and is sent
 * once that stream is in. The last pick of each kind wins.
 */
export type TrackPick = { id: string; index?: number };
export type StreamChange<Audio> = {
  quality?: { label: string; capKbps?: number | null };
  audio?: Audio;
  /** Null turns subtitles off; left out, they stay as they are. */
  subtitle?: TrackPick | null;
  /** Read the plan again for a subtitle just downloaded or translated. */
  refresh?: true;
};

export class QueuedChanges<Audio> {
  private change: StreamChange<Audio> = {};
  private waiting: Array<(changed: boolean) => void> = [];

  get empty() { return Object.keys(this.change).length === 0; }

  /** A pick to send later. Resolves with whether the last queued change was made. */
  add(change: StreamChange<Audio>): Promise<boolean> {
    this.change = { ...this.change, ...change };
    return this.wait();
  }

  /** A pick whose stream was replaced before it was answered: sent again, unless picked over since. */
  again(change: StreamChange<Audio>): Promise<boolean> {
    this.change = { ...change, ...this.change };
    return this.wait();
  }

  /**
   * The next request's worth: the quality, else the tracks together, else the refresh. `done` takes
   * its result.
   */
  take(): { change: StreamChange<Audio>; done: (changed: boolean) => void } {
    const { quality, ...others } = this.change;
    const { refresh, ...tracks } = others;
    let change: StreamChange<Audio>;
    if (quality) {
      change = { quality };
      this.change = others;
    } else if (Object.keys(tracks).length) {
      change = tracks;
      this.change = refresh ? { refresh } : {};
    } else {
      change = this.change;
      this.change = {};
    }
    const waiting = this.empty ? this.waiting.splice(0) : [];
    return { change, done: changed => waiting.forEach(resolve => resolve(changed)) };
  }

  /** Nothing is left to send them to. */
  clear() {
    this.change = {};
    this.waiting.splice(0).forEach(resolve => resolve(false));
  }

  private wait() { return new Promise<boolean>(resolve => { this.waiting.push(resolve); }); }
}
