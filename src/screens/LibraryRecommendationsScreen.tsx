import { profileScope } from "../core/profileScope";
import { useCallback, useEffect, useMemo, useState } from "react";
import { getLibrariesRails } from "../api/silo";
import { FeaturedRailsScreen } from "../components/FeaturedRailsScreen";
import { RecommendationsContext } from "../components/RecommendationsContext";
import { focusFirstContentCard } from "../navigation/spatial";
import { useHomeRemovals, withoutRemovedSince } from "../core/homeDismissal";
import { useWatchStateRefresh } from "../core/watchState";
import type { HomeRail, OpenItem, Session, SiloLibrary } from "../types";
import { LoadingState } from "../components/LoadingState";

export function LibraryRecommendationsScreen({
  session,
  title,
  libraries,
  onOpen,
  onExplore
}: {
  session: Session;
  title: string;
  libraries: SiloLibrary[];
  onOpen: OpenItem;
  onExplore?: (rail: HomeRail) => void;
}) {
  // App builds the list anew each time it draws; keyed by the ids, a redraw doesn't load the rows again (#700).
  const libraryIds = libraries.map(library => library.id).join(",");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const shown = useMemo(() => libraries, [libraryIds]);
  const [rails, setRails] = useState<HomeRail[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    const startedAt = performance.now();
    getLibrariesRails(session, shown)
      .then(next => { if (alive) { setRails(withoutRemovedSince(session, next, startedAt)); setError(null); } })
      .catch(cause => {
        if (alive) setError(cause);
      })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [session, shown, title, attempt]);

  const refreshRails = useCallback(() => {
    const startedAt = performance.now();
    return getLibrariesRails(session, shown)
      .then(next => { setRails(withoutRemovedSince(session, next, startedAt)); setError(null); })
      .catch(() => undefined);
  }, [session, shown]);
  const { visible, remove } = useHomeRemovals(session, rails, setRails);

  useWatchStateRefresh(refreshRails, 300, 20_000);

  useEffect(() => {
    if (loading || error) return;
    // Back from a title puts focus back on its card (FeaturedRailsScreen restoreKey); only
    // when nothing in the rows has focus does the first card take it.
    const frame = requestAnimationFrame(() => {
      if (!document.activeElement?.closest(".home-rails")) focusFirstContentCard();
    });
    return () => cancelAnimationFrame(frame);
    // Only when a load ends: rows that come in later by themselves leave focus where it is.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading]);

  if (loading && !error) return <LoadingState label={`Loading ${title}...`} />;

  return (
    <RecommendationsContext.Provider value={true}>
    <FeaturedRailsScreen
      rails={visible}
      session={session}
      onOpen={onOpen}
      onExplore={onExplore}
      onRemove={remove}
      error={error}
      errorTitle={`Couldn't load ${title}`}
      onRetry={() => setAttempt(value => value + 1)}
      retrying={loading}
      emptyMark="✦"
      emptyTitle={`No ${title} recommendations yet`}
      emptyDescription="There aren’t any picks for this library right now."
      restoreKey={`recommended|${profileScope(session)}|${libraryIds}`}
    />
    </RecommendationsContext.Provider>
  );
}
