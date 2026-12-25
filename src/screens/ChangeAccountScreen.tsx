import { useEffect, useRef, useState } from "react";
import { serverRegistry } from "../core/serverRegistry";
import type { Account, ServerEntry } from "../types";

/**
 * Change Account (#181, Android TV's TvChangeAccountScreen): the saved servers on the left,
 * the active one first and then by last use, with Add server under them; beside them, the
 * focused server's accounts, each with Current or Sign in again, then "Add an account".
 *
 * Focus starts on the open account. On the root screen (`root`: no account is open, at launch
 * with several accounts saved or after signing out of one) Back goes from the accounts to the
 * servers first; from the servers it is the app's (the entry-page rule). Opened from a signed-in
 * account, Back is the app's too, and returns to that account.
 */
export function ChangeAccountScreen({
  root,
  currentAccountId,
  shownServerId,
  onChoose,
  onAddAccount,
  onAddServer
}: {
  root: boolean;
  /** The account open when this screen was asked for, if any. */
  currentAccountId?: string;
  /** The server to open on, where it isn't the active one. */
  shownServerId?: string;
  onChoose: (server: ServerEntry, account: Account) => void;
  onAddAccount: (server: ServerEntry) => void;
  onAddServer: () => void;
}) {
  const [servers] = useState(() => {
    const all = serverRegistry.all();
    const activeId = shownServerId ?? serverRegistry.active()?.id;
    return [...all.filter(server => server.id === activeId), ...all.filter(server => server.id !== activeId)];
  });
  const [shownId, setShownId] = useState(servers[0]?.id);
  const shown = servers.find(server => server.id === shownId) ?? servers[0];
  const accounts = shown ? [...shown.accounts].sort((a, b) => b.lastUsedAt - a.lastUsedAt) : [];
  const paneRef = useRef<HTMLDivElement | null>(null);
  const railRef = useRef<HTMLDivElement | null>(null);

  // Focus starts on the open account, else the first account, else Add an account.
  useEffect(() => {
    const pane = paneRef.current;
    const target = pane?.querySelector<HTMLElement>('[aria-current="true"]') ?? pane?.querySelector<HTMLElement>("[data-tv-focusable]");
    target?.focus({ preventScroll: true });
  }, []);

  // Right from the servers goes to the open account, else the first one; Left from the accounts
  // goes to the server they belong to (Android), not whichever row is nearest.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
      const inRail = railRef.current?.contains(document.activeElement);
      const inPane = paneRef.current?.contains(document.activeElement);
      let target: HTMLElement | null | undefined;
      if (event.key === "ArrowRight" && inRail) {
        target = paneRef.current?.querySelector<HTMLElement>('[aria-current="true"]') ?? paneRef.current?.querySelector<HTMLElement>("[data-tv-focusable]");
      } else if (event.key === "ArrowLeft" && inPane) {
        target = railRef.current?.querySelector<HTMLElement>(`[data-server-id="${shown?.id}"]`);
      } else if (inRail || inPane) {
        // Nothing further that way.
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (!target) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      // Not preventScroll: with more accounts than fit, the target can be off screen.
      target.focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [shown?.id]);

  // Root screen: Back steps from the accounts to the servers before it leaves the app.
  useEffect(() => {
    if (!root) return;
    const onKey = (event: KeyboardEvent) => {
      if (!["Escape", "Back", "GoBack", "BrowserBack"].includes(event.key) && event.keyCode !== 461 && event.keyCode !== 10009 && event.key !== "Backspace") return;
      if (!paneRef.current?.contains(document.activeElement)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.repeat) return;
      railRef.current?.querySelector<HTMLElement>(`[data-server-id="${shown?.id}"]`)?.focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [root, shown?.id]);

  return (
    <main className="login-shell change-account">
      <section className="login-card change-account-card">
        <h1>Change account</h1>
        <p>Choose a server, then the account to use on it.</p>
        <div className="change-account-columns">
          <div className="server-list change-account-rail" ref={railRef} aria-label="Servers">
            {servers.map(server => (
              <button
                key={server.id}
                type="button"
                data-tv-focusable="true"
                data-server-id={server.id}
                className="server-row"
                aria-current={server.id === shown?.id ? "true" : undefined}
                onFocus={() => setShownId(server.id)}
                onClick={() => {
                  setShownId(server.id);
                  paneRef.current?.querySelector<HTMLElement>("[data-tv-focusable]")?.focus();
                }}
              >
                <span><strong>{server.name}</strong></span>
              </button>
            ))}
            <button type="button" data-tv-focusable="true" className="server-row change-account-add" onClick={onAddServer}>
              <span><strong>Add server</strong></span>
            </button>
          </div>
          <div className="server-list change-account-pane" ref={paneRef} aria-label={shown ? `Accounts on ${shown.name}` : "Accounts"}>
            {shown ? accounts.map(account => {
              const badge = !account.session ? "Sign in again" : account.id === currentAccountId ? "Current" : "";
              return (
                <button
                  key={account.id}
                  type="button"
                  data-tv-focusable="true"
                  className="server-row"
                  aria-current={account.id === currentAccountId ? "true" : undefined}
                  aria-label={[account.username || "Account", badge].filter(Boolean).join(", ")}
                  onClick={() => onChoose(shown, account)}
                >
                  <span className="change-account-name">
                    <i aria-hidden="true">{(account.username || "?").slice(0, 1).toUpperCase()}</i>
                    <strong>{account.username || "Account"}</strong>
                  </span>
                  {badge ? <b className={account.session ? undefined : "change-account-warning"}>{badge}</b> : null}
                </button>
              );
            }) : null}
            {shown ? (
              <button type="button" data-tv-focusable="true" className="server-row change-account-add" onClick={() => onAddAccount(shown)}>
                <span><strong>Add an account</strong><small>Sign in on {shown.name}</small></span>
              </button>
            ) : null}
          </div>
        </div>
      </section>
    </main>
  );
}
