import { profileScope } from "../core/profileScope";
import { useEffect, useMemo, useRef, useState } from "react";
import { TvButton } from "../components/TvButton";
import {
  cancelMediaRequest,
  removeFailedRequest,
  createMediaRequest,
  getMyRequests,
  getRequestDetail,
  getRequestsDiscover,
  getRequestsFeatureStatus,
  requestArtworkUrl,
  searchRequests,
  setRequestFollow
} from "../api/silo";
import { errorText, refusalText } from "../api/errors";
import { releaseWhenRemoved } from "../core/lazyImage";
import { focusFirstContentCard } from "../navigation/spatial";
import type { Session, SiloMediaRequest, SiloRequestResult } from "../types";
import { LoadingState } from "../components/LoadingState";
import { LoadError } from "../components/LoadError";

type RequestsTab = "discover" | "mine";

function requestStateLabel(state?: string, fallback?: string) {
  return (state || fallback || "pending").replace(/_/g, " ");
}

export function RequestsScreen({ session }: { session: Session }) {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [followSupported, setFollowSupported] = useState(false);
  const [tab, setTab] = useState<RequestsTab>("discover");
  const [rows, setRows] = useState<Array<{ key: string; title: string; items: SiloRequestResult[] }>>([]);
  const [requests, setRequests] = useState<SiloMediaRequest[]>([]);
  const [query, setQuery] = useState("");
  const [mediaType, setMediaType] = useState("all");
  const [searchResults, setSearchResults] = useState<SiloRequestResult[] | null>(null);
  const [selected, setSelected] = useState<SiloRequestResult | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const [searchError, setSearchError] = useState<unknown>(null);
  const [searching, setSearching] = useState(false);
  const [searchAttempt, setSearchAttempt] = useState(0);
  const [notice, setNotice] = useState("");
  const [cancelingId, setCancelingId] = useState("");
  const [removeSupported, setRemoveSupported] = useState(false);
  /** The failed request the viewer asked to remove, waiting for the confirmation (#172). */
  const [removeCandidate, setRemoveCandidate] = useState<SiloMediaRequest | null>(null);
  const [removingId, setRemovingId] = useState("");
  /** Bumped by every change this screen makes to the list, so an older re-read can't undo it. */
  const listVersion = useRef(0);
  /** The server and profile now shown; a re-read for another one is dropped. */
  const scope = profileScope(session);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const [actionError, setActionError] = useState("");

  const visibleResults = useMemo(() => searchResults ?? [], [searchResults]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    getRequestsFeatureStatus(session)
      .then(async status => {
        if (!alive) return;
        const permitted = status.requests_enabled && status.allowed === true && status.state === "available";
        setAvailable(permitted);
        setFollowSupported(status.follow_supported === true);
        setRemoveSupported(status.remove_failed_supported === true);
        if (!permitted) { setError(null); return; }
        const [discover, mine] = await Promise.all([getRequestsDiscover(session), getMyRequests(session)]);
        if (!alive) return;
        setRows(discover);
        setRequests(mine);
        setError(null);
      })
      .catch(cause => { if (alive) setError(cause); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [session, attempt]);

  useEffect(() => {
    if (!query.trim()) {
      setSearchResults(null);
      setSearchError(null);
      return;
    }
    let alive = true;
    const timer = window.setTimeout(() => {
      setSearching(true);
      searchRequests(session, query.trim(), mediaType)
        .then(result => { if (alive) { setSearchResults(result); setSearchError(null); } })
        .catch(cause => { if (alive) setSearchError(cause); })
        .finally(() => { if (alive) setSearching(false); });
    }, 350);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [session, query, mediaType, searchAttempt]);

  useEffect(() => {
    if (loading || error || searchError || selected) return;
    const frame = requestAnimationFrame(focusFirstContentCard);
    return () => cancelAnimationFrame(frame);
  }, [loading, selected, tab, rows, requests, searchResults]);

  async function openItem(item: SiloRequestResult) {
    setSelected(item);
    setDetailLoading(true);
    setActionError("");
    try {
      setSelected(await getRequestDetail(session, item));
    } catch (cause) {
      setActionError(errorText(cause, "Couldn't load request details."));
    } finally {
      setDetailLoading(false);
    }
  }

  async function submitRequest(item: SiloRequestResult) {
    setBusy(true);
    setActionError("");
    try {
      const request = await createMediaRequest(session, item);
      setRequests(current => [request, ...current.filter(existing => existing.id !== request.id)]);
      setNotice(`Request submitted for ${request.title}.`);
      setSelected(null);
      setTab("mine");
    } catch (cause) {
      setActionError(refusalText(cause, "Couldn't submit this request."));
    } finally {
      setBusy(false);
    }
  }

  async function toggleFollow(item: SiloRequestResult) {
    setBusy(true);
    setActionError("");
    try {
      await setRequestFollow(session, item, !item.following);
      setSelected({ ...item, following: !item.following });
    } catch (cause) {
      setActionError(errorText(cause, "Couldn't update notifications."));
    } finally {
      setBusy(false);
    }
  }

  async function cancelRequest(request: SiloMediaRequest) {
    setCancelingId(request.id);
    setActionError("");
    try {
      const updated = await cancelMediaRequest(session, request.id);
      listVersion.current += 1;
      setRequests(current => current.map(item => item.id === updated.id ? updated : item));
    } catch (cause) {
      setActionError(errorText(cause, "Couldn't cancel this request."));
    } finally {
      setCancelingId("");
    }
  }

  // The confirmation takes Back (keep the request) before the screen does.
  useEffect(() => {
    if (!removeCandidate) return;
    const onKey = (event: KeyboardEvent) => {
      if (!["Escape", "Backspace", "Back", "GoBack", "BrowserBack"].includes(event.key) && event.keyCode !== 461 && event.keyCode !== 10009) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      keepRequest();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [removeCandidate]);

  function keepRequest() {
    const id = removeCandidate?.id;
    setRemoveCandidate(null);
    if (id) requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-request-remove="${CSS.escape(id)}"]`)?.focus());
  }

  /** Android TV and the web: removes a failed request that delivered nothing, after asking. */
  async function removeRequest(request: SiloMediaRequest) {
    setRemoveCandidate(null);
    // One removal at a time, so a conflict's re-read can't bring back a request removed meanwhile.
    if (removingId) return;
    setRemovingId(request.id);
    setActionError("");
    setNotice("");
    // Focus moves to the row that takes its place, not to the top bar.
    const rows = Array.from(document.querySelectorAll<HTMLElement>(".request-row-title"));
    const at = rows.findIndex(row => row.closest("[data-request-id]")?.getAttribute("data-request-id") === request.id);
    try {
      const result = await removeFailedRequest(session, request.id);
      if (result === "removed") {
        listVersion.current += 1;
        setRequests(current => current.filter(item => item.id !== request.id));
        setNotice("Request removed");
        requestAnimationFrame(() => {
          const remaining = Array.from(document.querySelectorAll<HTMLElement>(".request-row-title"));
          (remaining[Math.min(at, remaining.length - 1)] ?? remaining[0])?.focus();
        });
      } else {
        setActionError("This request changed since the list loaded, so nothing was removed.");
        // Applied only if nothing changed the list meanwhile and the profile is still the same.
        const version = listVersion.current;
        const startedFor = scopeRef.current;
        const fresh = await getMyRequests(session);
        if (listVersion.current === version && scopeRef.current === startedFor) setRequests(fresh);
      }
    } catch (cause) {
      setActionError(errorText(cause, "Couldn't remove this request."));
    } finally {
      setRemovingId("");
    }
  }

  if (selected) {
    return (
      <main className="content-screen requests-screen" onKeyDownCapture={event => {
        if (["Escape", "Backspace", "Back", "GoBack", "BrowserBack"].includes(event.key) || event.keyCode === 461 || event.keyCode === 10009) {
          setSelected(null);
          event.preventDefault();
          event.stopPropagation();
        }
      }}>
        <button data-tv-focusable="true" className="tv-button secondary" onClick={() => setSelected(null)}>‹ Requests</button>
        <div className="request-detail">
          {requestArtworkUrl(selected.backdropPath) ? <img className="request-detail-backdrop" src={requestArtworkUrl(selected.backdropPath)} alt="" /> : null}
          <div className="request-detail-copy">
            <div className="eyebrow">{selected.mediaType} {selected.year ? `· ${selected.year}` : ""}</div>
            <h1>{selected.title}</h1>
            <p>{selected.overview}</p>
            <div className="request-detail-state">{selected.availability === "available" ? "Available in your library" : requestStateLabel(undefined, selected.reason)}</div>
            {actionError ? <div className="error">{actionError}</div> : null}
            {detailLoading ? <LoadingState label="Loading title details" /> : null}
            <div className="request-detail-actions">
              {selected.requestable ? (
                <button data-tv-focusable="true" className="tv-button" disabled={busy} onClick={() => void submitRequest(selected)}>＋ Request</button>
              ) : null}
              {followSupported && selected.availability !== "available" ? (
                <button data-tv-focusable="true" className="tv-button secondary" disabled={busy} onClick={() => void toggleFollow(selected)}>
                  {selected.following ? "✓ Following" : "◉ Notify me"}
                </button>
              ) : null}
            </div>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="content-screen requests-screen">
      <div className="requests-controls">
        <div className="requests-tabs">
          <button data-tv-focusable="true" className={`library-view-tab ${tab === "discover" ? "active" : ""}`} onClick={() => setTab("discover")}>Discover</button>
          <button data-tv-focusable="true" className={`library-view-tab ${tab === "mine" ? "active" : ""}`} onClick={() => setTab("mine")}>My Requests</button>
        </div>
        {tab === "discover" ? (
          <div className="requests-search">
            <input data-tv-focusable="true" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search movies, series, audiobooks…" aria-label="Search requests" />
            <select data-tv-focusable="true" value={mediaType} onChange={event => setMediaType(event.target.value)} aria-label="Media type">
              <option value="all">All types</option>
              <option value="movie">Movies</option>
              <option value="series">Series</option>
              <option value="audiobook">Audiobooks</option>
            </select>
          </div>
        ) : null}
      </div>
      {notice ? <div className="success-message" role="status">{notice}</div> : null}
      {actionError ? <div className="error">{actionError}</div> : null}
      {error ? (
        <LoadError title="Couldn't load requests" cause={error} busy={loading} onRetry={() => setAttempt(value => value + 1)} />
      ) : loading ? <LoadingState label="Loading requests" /> : available === false ? (
        <div className="empty-state"><h2>Requests unavailable</h2><p>Requests are disabled for this server or profile.</p></div>
      ) : tab === "mine" ? requests.length ? (
        <div className="request-list">
          {requests.map(request => (
            <article key={request.id} className="request-row" data-request-id={request.id}>
              <div>
                <button className="request-row-title" data-tv-focusable="true" onClick={() => void openItem({
                  mediaType: request.mediaType,
                  tmdbId: request.tmdbId,
                  title: request.title,
                  year: request.year,
                  overview: "",
                  availability: "missing",
                  requestable: false,
                  reason: requestStateLabel(request.state, request.status),
                  requestId: request.id,
                  following: false
                })}>{request.title}</button>
                <small>{request.year ?? request.mediaType} · {requestStateLabel(request.state, request.status)}</small>
              </div>
              {request.outcome === "active" ? <button data-tv-focusable="true" className="tv-button secondary" disabled={cancelingId === request.id || removingId !== ""} onClick={() => void cancelRequest(request)}>{cancelingId === request.id ? "Cancelling…" : "Cancel request"}</button> : null}
              {removeSupported && request.removable ? <button data-tv-focusable="true" data-request-remove={request.id} className="tv-button secondary" disabled={removingId !== "" || cancelingId !== ""} onClick={() => setRemoveCandidate(request)}>{removingId === request.id ? "Removing…" : "Remove request"}</button> : null}
            </article>
          ))}
        </div>
      ) : <div className="empty-state"><h2>No requests yet</h2><p>Browse titles and request something to watch.</p></div> : (
        searchError ? (
          <LoadError title="Couldn't search" cause={searchError} busy={searching} onRetry={() => setSearchAttempt(value => value + 1)} />
        ) : searchResults ? (
          <section className="request-results">
            <h2>Search results</h2>
            <div className="request-grid">{visibleResults.map(item => <RequestCard key={`${item.mediaType}-${item.tmdbId}`} item={item} onOpen={() => void openItem(item)} />)}</div>
            {!visibleResults.length ? <div className="empty-state compact-empty-state"><h2>No matches</h2></div> : null}
          </section>
        ) : rows.map(row => (
          <section className="request-results" key={row.key}>
            <h2>{row.title}</h2>
            <div className="request-grid">{row.items.map(item => <RequestCard key={`${item.mediaType}-${item.tmdbId}`} item={item} onOpen={() => void openItem(item)} />)}</div>
          </section>
        ))
      )}
      {removeCandidate ? (
        <div className="details-more-scrim" data-modal="true" onClick={keepRequest}>
          <div className="details-more settings-confirm" role="alertdialog" aria-label="Remove this request" onClick={event => event.stopPropagation()}>
            <h2>Remove this request?</h2>
            <p>{removeCandidate.title}</p>
            <div className="settings-confirm-actions">
              <TvButton className="secondary" autoFocus onClick={keepRequest}>Keep request</TvButton>
              <TvButton className="destructive" onClick={() => void removeRequest(removeCandidate)}>Remove request</TvButton>
            </div>
          </div>
        </div>
      ) : null}
    </main>
  );
}

function RequestCard({ item, onOpen }: { item: SiloRequestResult; onOpen: () => void }) {
  const image = requestArtworkUrl(item.posterPath);
  return (
    <button data-tv-focusable="true" className="request-card" onClick={onOpen} aria-label={`${item.title}, ${item.year ?? item.mediaType}`}>
      <div className="request-card-art">
        {image ? <img ref={releaseWhenRemoved} src={image} alt="" loading="lazy" /> : <span aria-hidden="true">{item.title.slice(0, 1)}</span>}
      </div>
      <strong>{item.title}</strong>
      <small>{item.year ?? item.mediaType} · {item.availability === "available" ? "Available" : item.requestable ? "Requestable" : requestStateLabel(undefined, item.reason)}</small>
    </button>
  );
}
