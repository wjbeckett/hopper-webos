import { useEffect, useMemo, useRef, useState } from "react";
import { getCalendar, imageUrl } from "../api/silo";
import { MediaCard } from "../components/MediaCard";
import { forgetPlace, rememberedPlace, rememberPlace, type CardPlace } from "../core/returnPlace";
import { useGridEntryFocus } from "../navigation/entryFocus";
import { focusReturnedCard } from "../navigation/spatial";
import type { OpenItem, Session, SiloCalendarItem, SiloItem } from "../types";
import { LoadingState } from "../components/LoadingState";
import { LoadError } from "../components/LoadError";
import { readCalendarFilter, writeCalendarFilter, type CalendarFilter } from "../core/calendarFilter";

/** Where Back returns to: the release, on the day and filter it was found under. */
type CalendarPlace = CardPlace & { date: string; filter: CalendarFilter };

function dateKey(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function mondayOf(date: Date) {
  const monday = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  return monday;
}

function calendarItemToSiloItem(item: SiloCalendarItem): SiloItem {
  const episode = item.type.toLowerCase() === "episode";
  return {
    Id: item.contentId,
    Name: item.episodeTitle || item.title,
    Type: episode ? "Episode" : "Movie",
    SeriesName: episode ? item.title : undefined,
    SeriesId: episode ? item.seriesId : undefined,
    ParentIndexNumber: item.seasonNumber,
    IndexNumber: item.episodeNumber,
    ProductionYear: Number(item.airDate.slice(0, 4)) || undefined,
    PosterUrl: item.posterUrl,
    PosterThumbhash: item.posterThumbhash,
    UserData: { Played: item.watched }
  };
}

/** Play is offered once a movie or episode is out; a season premiere isn't a title of its own. */
function released(item: SiloCalendarItem) {
  return ["movie", "episode"].includes(item.type.toLowerCase()) && item.localAirDate.slice(0, 10) <= dateKey(new Date());
}

const filters: { value: CalendarFilter; label: string }[] = [
  { value: "following", label: "Following" },
  { value: "trending", label: "Trending" },
  { value: "all", label: "All" }
];

export function CalendarScreen({ session, onOpen }: {
  session: Session;
  onOpen: OpenItem;
}) {
  const [returned] = useState(() => rememberedPlace<CalendarPlace>(session, "calendar"));
  const [week, setWeek] = useState(() => mondayOf(returned ? new Date(`${returned.date}T12:00:00`) : new Date()));
  const [selectedDate, setSelectedDate] = useState(() => returned?.date ?? dateKey(new Date()));
  const [filter, setFilter] = useState<CalendarFilter>(() => returned?.filter ?? readCalendarFilter());
  const [days, setDays] = useState<Awaited<ReturnType<typeof getCalendar>>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  /** Bumped when the app is shown again (#557): the week is read again behind what is on screen. */
  const [shown, setShown] = useState(0);
  const quiet = useRef(false);
  /** The place of the focused card in its day when a quiet reload began: focus stays there if the card went. */
  const refocus = useRef<number | null>(null);
  /** A week on screen, loaded and not failed: only that is reloaded behind. */
  const settled = useRef(false);
  settled.current = !loading && !error;

  const dates = useMemo(() => Array.from({ length: 7 }, (_, index) => {
    const date = new Date(week);
    date.setDate(week.getDate() + index);
    return date;
  }), [week]);
  // Memoised: a new empty array on every render re-ran the focus effect below on every render.
  const isCurrentWeek = dateKey(week) === dateKey(mondayOf(new Date()));
  // "June 2026", taken from the Thursday so a week across two months shows the month most of it is in
  // (Android TV's monthYearLabel, tvOS monthLabel).
  const monthLabel = dates[3].toLocaleDateString(undefined, { month: "long", year: "numeric" });
  const selectedItems = useMemo(() => days.find(day => day.date === selectedDate)?.items ?? [], [days, selectedDate]);

  useEffect(() => {
    let alive = true;
    const end = new Date(week);
    end.setDate(week.getDate() + 6);
    // Coming back to the app reloads behind the week on screen: nothing blanks, and a failure keeps it.
    const behind = quiet.current;
    quiet.current = false;
    if (!behind) setLoading(true);
    getCalendar(session, dateKey(week), dateKey(end), filter)
      .then(result => {
        if (!alive) return;
        if (behind) {
          const cards = Array.from(document.querySelectorAll(".calendar-screen .library-grid .media-card"));
          const index = cards.indexOf(document.activeElement as Element);
          refocus.current = index >= 0 ? index : null;
        }
        setDays(result);
        setError(null);
      })
      .catch(cause => { if (alive && !behind) setError(cause); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [session, week, filter, attempt, shown]);

  // Android TV reloads Calendar when it is shown again (silo-android#1428), so ticks, new entries
  // and Today are current after the TV was left on it overnight. Never while hidden.
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) return;
      // A load still running, or a failed one, starts again as usual.
      quiet.current = settled.current;
      setShown(value => value + 1);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  // A reload that took away the focused card: focus goes to the card now in its place, else the
  // day's last, else the filters. Nothing moves while focus is still on a card.
  useEffect(() => {
    const index = refocus.current;
    refocus.current = null;
    if (index == null) return;
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active && active.isConnected && active.closest(".calendar-screen .library-grid .media-card")) return;
      const count = document.querySelectorAll(".calendar-screen .library-grid .media-card").length;
      focusReturnedCard(Math.max(0, Math.min(index, count - 1)));
    });
    return () => cancelAnimationFrame(frame);
  }, [days]);

  const cardIds = useMemo(() => selectedItems.map(item => item.contentId), [selectedItems]);
  useGridEntryFocus(loading || Boolean(error), cardIds, returned, () => forgetPlace("calendar"));

  function moveWeek(amount: number) {
    const next = new Date(week);
    next.setDate(week.getDate() + amount * 7);
    setWeek(next);
    setSelectedDate(dateKey(next));
  }

  function goToToday() {
    const today = new Date();
    setWeek(mondayOf(today));
    setSelectedDate(dateKey(today));
    // The Today button goes away in the current week, so focus moves to today in the week row.
    requestAnimationFrame(() => document.querySelector<HTMLElement>(".calendar-week .calendar-day[aria-pressed='true']")?.focus());
  }

  return (
    <main className="content-screen calendar-screen">
      {/* Android TV's layout: the filters as one segmented row, then the week with a chevron on
          each side, a Today button when another week is shown, and the month. Each is a data-nav-row, so Left and Right stay in it (#152). */}
      <div className="calendar-filters" role="group" aria-label="Calendar filter" data-nav-row="true">
        {filters.map(option => (
          <button
            key={option.value}
            type="button"
            data-tv-focusable="true"
            className={`library-view-tab ${filter === option.value ? "active" : ""}`}
            aria-pressed={filter === option.value}
            onClick={() => { writeCalendarFilter(option.value); setFilter(option.value); }}
          >
            {option.label}
          </button>
        ))}
      </div>
      <div className="calendar-week-row" data-nav-row="true">
        <button type="button" className="calendar-chevron" data-tv-focusable="true" aria-label="Previous week" onClick={() => moveWeek(-1)}>‹</button>
        <div className="calendar-week" aria-label="Week">
          {dates.map(date => {
            const key = dateKey(date);
            const count = days.find(day => day.date === key)?.items.length ?? 0;
            return (
              <button
                key={key}
                type="button"
                data-tv-focusable="true"
                className={`calendar-day ${selectedDate === key ? "active" : ""}`}
                aria-pressed={selectedDate === key}
                onClick={() => setSelectedDate(key)}
              >
                <span>{date.toLocaleDateString(undefined, { weekday: "short" })}</span>
                <strong>{date.getDate()}</strong>
                <small>{count ? `${count} ${count === 1 ? "title" : "titles"}` : "—"}</small>
              </button>
            );
          })}
        </div>
        <button type="button" className="calendar-chevron" data-tv-focusable="true" aria-label="Next week" onClick={() => moveWeek(1)}>›</button>
        {isCurrentWeek ? null : (
          <button type="button" className="calendar-today" data-tv-focusable="true" onClick={goToToday}>Today</button>
        )}
        <span className="calendar-month">{monthLabel}</span>
      </div>
      {error ? (
        <LoadError title="Couldn't load the release calendar" cause={error} busy={loading} placesFocus onRetry={() => setAttempt(value => value + 1)} />
      ) : loading ? <LoadingState label="Loading release calendar" /> : selectedItems.length ? (
        <section className="calendar-releases" aria-label={`Releases for ${selectedDate}`}>
          <h2>{new Date(`${selectedDate}T12:00:00`).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}</h2>
          <div className="library-grid">
            {selectedItems.map((calendarItem, index) => {
              const item = calendarItemToSiloItem(calendarItem);
              return (
                <div className="calendar-release" key={calendarItem.contentId}>
                  <MediaCard session={session} item={item} image={imageUrl(session, item)} offersPlay={released(calendarItem)} onOpen={options => { rememberPlace<CalendarPlace>(session, "calendar", { id: calendarItem.contentId, index, date: selectedDate, filter }); onOpen(item, options); }} />
                  <div className="calendar-release-meta">
                    {calendarItem.airTime ? <span>{calendarItem.airTime}</span> : null}
                    {calendarItem.badges.map(badge => <span key={badge}>{badge.replace(/_/g, " ")}</span>)}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ) : <div className="empty-state compact-empty-state"><h2>No releases for this day</h2><p>Choose another day or calendar filter.</p></div>}
    </main>
  );
}
