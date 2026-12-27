import { useEffect, useRef, useState } from "react";
import type { ServerCheck, ServerProblem } from "../api/serverCheck";
import { isServerProblem } from "../api/serverCheck";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { TvButton } from "../components/TvButton";

/** Android's words for each reason, with Hopper for the app's name. */
const PROBLEMS: Record<ServerProblem, { badge: string; title: string; lead: string; still: string }> = {
  "needs-setup": {
    badge: "Setup needed",
    title: "This server isn't ready",
    lead: "Ask the server administrator to finish setup, then try again.",
    still: "This server still needs administrator setup."
  },
  "not-recognized": {
    badge: "Not recognized",
    title: "Can't open this server",
    lead: "The server may have moved, been reset, or this address may no longer point to Silo.",
    still: "This address still doesn't look like a Silo server."
  },
  "server-update": {
    badge: "Update needed",
    title: "Server update required",
    lead: "This server needs to be updated before this version of Hopper can use it.",
    still: "This server still needs to be updated."
  },
  "app-update": {
    badge: "Update needed",
    title: "Update Hopper",
    lead: "Update Hopper to keep using this server.",
    still: "This server still requires a newer version of Hopper."
  }
};

const UNREACHABLE = "We still can't reach this server. Your saved sign-in information is unchanged.";

/**
 * The page for a saved server that answers but can't be used (#598), Android TV's
 * TvServerRecoveryScreen. Nothing saved changes until Forget is confirmed.
 */
export function ServerRecoveryScreen({ problem, serverName, serverUrl, onCheck, onProblem, onContinue, onManageServers, onChangeAccount, onForget, askToForget }: {
  problem: ServerProblem;
  serverName: string;
  serverUrl: string;
  onCheck: () => Promise<ServerCheck>;
  /** Try again found something else wrong. */
  onProblem: (problem: ServerProblem) => void;
  /** The server works again. */
  onContinue: () => void;
  onManageServers: () => void;
  /** Absent while there is no other account to open. */
  onChangeAccount?: () => void;
  onForget: () => void;
  /** Opens the question before Forget; a child's profile is asked for the PIN first. */
  askToForget: (open: () => void) => void;
}) {
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState("");
  const [confirming, setConfirming] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const { badge, title, lead, still } = PROBLEMS[problem];
  const host = serverUrl.replace(/^https?:\/\//, "").replace(/\/+$/, "");

  async function retry() {
    if (checking) return;
    setChecking(true);
    setMessage("");
    const result = await onCheck();
    if (!alive.current) return;
    setChecking(false);
    if (result === "usable" || result === "sign-in") onContinue();
    else if (!isServerProblem(result)) setMessage(UNREACHABLE);
    else if (result === problem) setMessage(still);
    else onProblem(result);
  }

  // Never disabled while checking: that would leave the remote with nothing to focus.
  const unlessChecking = (action: () => void) => () => { if (!checking) action(); };

  return (
    <main className="login-shell server-recovery">
      <section className="login-card wide-login-card">
        <div className="server-recovery-server">
          <span>
            <strong>{serverName}</strong>
            <small>{host}</small>
          </span>
          <b>{badge}</b>
        </div>
        <h1>{title}</h1>
        <p>{lead} Your saved sign-in information has not been removed.</p>
        <p className="server-recovery-message" role="status">{message}</p>
        <div className="server-recovery-actions">
          <TvButton autoFocus aria-busy={checking} onClick={() => void retry()}>{checking ? "Checking…" : "Try again"}</TvButton>
          <TvButton className="secondary" onClick={unlessChecking(onManageServers)}>Manage servers</TvButton>
          {onChangeAccount ? <TvButton className="secondary" onClick={unlessChecking(onChangeAccount)}>Change Account</TvButton> : null}
          <TvButton className="secondary" data-forget-server onClick={unlessChecking(() => askToForget(() => setConfirming(true)))}>Forget this server</TvButton>
        </div>
      </section>
      {confirming ? (
        <ConfirmDialog
          title="Forget this server?"
          body={`This removes the saved connection and sign-in credentials for ${serverName} from this TV. This can't be undone.`}
          confirm="Forget Server"
          onConfirm={onForget}
          onCancel={() => {
            setConfirming(false);
            requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-forget-server]")?.focus());
          }}
        />
      ) : null}
    </main>
  );
}
