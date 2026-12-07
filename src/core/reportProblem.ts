/**
 * The link behind Settings → Diagnostics → Report a Problem (#234): Hopper's GitHub bug form with
 * the facts that are hard to look up on a TV already filled in. Only the app version, its commit
 * and the TV's model and webOS version go in it; never the server address, account or logs.
 * Hopper sends nothing: the viewer opens the link on their phone and submits the form themselves.
 */
export const BUG_FORM_URL = "https://github.com/wjbeckett/hopper-webos/issues/new";

export function reportProblemUrl(app: { version: string; commit?: string }, tv: string): string {
  const params = new URLSearchParams({ template: "bug_report.yml", hopper: app.commit ? `${app.version} (${app.commit})` : app.version });
  if (tv) params.set("tv", tv);
  return `${BUG_FORM_URL}?${params.toString()}`;
}
