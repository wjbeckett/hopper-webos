/**
 * The version as Settings → Support & About, Report a Problem and the log sent to a phone show it (#339):
 * "1.3.0 (build 712, abc1234)" for a release, "1.3.0 (dev build 712, abc1234)" for a development
 * build made after 1.3.0. The build number and commit are left out when the build had no git.
 */
export function versionLabel(app: { version: string; dev?: boolean; build?: string; commit?: string }): string {
  const kind = app.dev ? "dev build" : "build";
  const extra = [app.build ? `${kind} ${app.build}` : app.dev ? kind : "", app.commit ?? ""].filter(Boolean).join(", ");
  return extra ? `${app.version} (${extra})` : app.version;
}
