import { profileScope } from "../core/profileScope";
import { useCallback, useEffect, useState } from "react";
import { getForYouRails } from "../api/silo";
import { FeaturedRailsScreen } from "../components/FeaturedRailsScreen";
import { RecommendationsContext } from "../components/RecommendationsContext";
import { focusFirstContentCard } from "../navigation/spatial";
import { useWatchStateRefresh } from "../core/watchState";
import type { HomeRail, OpenItem, Session } from "../types";
import { LoadingState } from "../components/LoadingState";

export function ForYouScreen({
  session,
  onOpen
}: {
  session: Session;
  onOpen: OpenItem;
}) {
  const [rails, setRails] = useState<HomeRail[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    getForYouRails(session)
      .then(next => { if (alive) { setRails(next); setError(null); } })
      .catch(cause => {
        if (alive) setError(cause);
      })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [session, attempt]);

  const refreshRails = useCallback(() => getForYouRails(session)
    .then(next => { setRails(next); setError(null); })
    .catch(() => undefined), [session]);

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

  if (loading && !error) return <LoadingState label="Loading recommendations" />;

  return (
    <RecommendationsContext.Provider value={true}>
    <FeaturedRailsScreen
      rails={rails}
      session={session}
      onOpen={onOpen}
      error={error}
      errorTitle="Couldn't load your recommendations"
      onRetry={() => setAttempt(value => value + 1)}
      retrying={loading}
      emptyMark="✦"
      emptyTitle="Nothing to recommend yet"
      emptyDescription="As you watch more, personalized picks will appear here."
      restoreKey={`for-you|${profileScope(session)}`}
    />
    </RecommendationsContext.Provider>
  );
}
