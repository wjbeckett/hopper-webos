import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { getCatalogItem, getItemBoxSet, getSimilarItems } from "../../api/silo";
import { audioGuidanceOn, subscribeAudioGuidance } from "../../platform/audioGuidance";
import { ENDING_OFFER_SECONDS, ENDING_READ_SECONDS, filmEndingContent, type FilmEndingContent } from "../../core/filmEnding";
import type { Session, SiloItem } from "../../types";

/** A slow answer leaves its part out; the page doesn't wait for it. */
const READ_TIMEOUT_MS = 4000;
/** The most the last frame stays up for a film that ended before its page was read (a skip to the end). */
const END_WAIT_MS = 1500;

function within<T>(read: Promise<T>, fallback: T, ms = READ_TIMEOUT_MS): Promise<T> {
  return Promise.race([read.catch(() => fallback), new Promise<T>(resolve => window.setTimeout(() => resolve(fallback), ms))]);
}

async function readEnding(session: Session, item: SiloItem): Promise<FilmEndingContent | null> {
  // A phone's borrowed profile (#156): its rating isn't this TV's to ask for, and a title's page here
  // is the TV profile's, which may not be allowed the title. The next film plays as that profile.
  const own = !session.temporary;
  const [boxSet, similar, fresh] = await Promise.all([
    within(getItemBoxSet(session, item.Id, item.LibraryId), null),
    own ? within(getSimilarItems(session, item.Id), []) : [],
    own ? within<SiloItem | null>(getCatalogItem(session, item.Id, item.LibraryId), null) : null
  ]);
  return filmEndingContent({ currentId: item.Id, boxSet, similar, canRate: fresh != null, rating: fresh?.UserRating });
}

type Options = {
  session: Session;
  item: SiloItem;
  /** Whether this title ends on a page at all (core/filmEnding endsWithPage). */
  enabled: boolean;
  playing: boolean;
  position: number;
  duration: number;
  /** Where the closing credits begin, when the server marks them. */
  creditsStart?: number;
  /** Something else has the viewer's attention: a skip pill's timer, a menu, a scrub. */
  busy: boolean;
};

/** The page a film ends on (#446), and the offer of it during the credits. */
export function useFilmEnding({ session, item, enabled, playing, position, duration, creditsStart, busy }: Options) {
  const [content, setContent] = useState<FilmEndingContent | null>(null);
  const [page, setPage] = useState<"playing" | "ended" | null>(null);
  const [offerSpent, setOfferSpent] = useState(false);
  const reading = useRef<Promise<FilmEndingContent | null> | null>(null);
  /** Leaves the player as the end of a film always has; set once the film has ended, and used once. */
  const finish = useRef<(() => void) | null>(null);
  /** The ended film's stop, for a title that starts from the page. */
  const stopped = useRef<Promise<void> | null>(null);
  const pressedOnOffer = useRef(false);
  useEffect(() => () => { finish.current = null; }, []);

  const read = useCallback(() => {
    if (!reading.current) {
      reading.current = readEnding(session, item).catch(() => null);
      void reading.current.then(setContent);
    }
    return reading.current;
  }, [session, item]);

  const closing = creditsStart != null && duration > 0 && creditsStart > duration / 2 ? creditsStart : null;
  const due = enabled && playing && duration > 0 && position >= Math.min(duration - ENDING_READ_SECONDS, closing ?? Infinity);
  useEffect(() => { if (due) void read(); }, [due, read]);

  const offered = enabled && content != null && page == null && !offerSpent && !busy && closing != null && position >= closing && position < duration - 1;
  const offerLeft = useRef(ENDING_OFFER_SECONDS);
  // While Audio Guidance is reading, the offer stays until the credits end (#459).
  const listening = useSyncExternalStore(subscribeAudioGuidance, audioGuidanceOn);
  useEffect(() => {
    if (!offered || !playing || listening) return;
    const timer = window.setInterval(() => { if (--offerLeft.current <= 0) setOfferSpent(true); }, 1000);
    return () => window.clearInterval(timer);
  }, [offered, playing, listening]);

  /** Leaves an ended film the way it always left. False when it hasn't ended. */
  const leave = useCallback(() => {
    const done = finish.current;
    finish.current = null;
    done?.();
    return done != null;
  }, []);

  const offeredRef = useRef(offered);
  offeredRef.current = offered;
  return useMemo(() => ({
    content, page, offered, leave,
    /** The film ended. True when this takes it from here: `done` runs when the viewer leaves, or at once with nothing to show. */
    filmEnded(stop: Promise<void>, done: () => void) {
      if (!enabled) return false;
      finish.current = done;
      stopped.current = stop;
      void within(read(), null, END_WAIT_MS).then(result => {
        if (!finish.current) return;
        if (!result) { leave(); return; }
        setContent(result);
        setPage("ended");
      });
      return true;
    },
    /** The film has ended and its session is closed: nothing may play it again. */
    hasEnded: () => finish.current != null,
    /** Takes the offer: the page, with the credits playing on in its corner. */
    open() { setPage("playing"); },
    close() { setPage(current => current === "playing" ? null : current); setOfferSpent(true); },
    dismissOffer() { setOfferSpent(true); },
    /** Another title opens from the page, so this film's own way out no longer applies. The film's stop, if it has ended. */
    release() { finish.current = null; return stopped.current; },
    /** OK went down. It takes the offer only if the offer was already there. */
    pressBegan() { pressedOnOffer.current = offeredRef.current; },
    pressTakesOffer: () => pressedOnOffer.current && offeredRef.current
  }), [content, page, offered, enabled, read, leave]);
}
