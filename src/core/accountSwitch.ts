/** Moving between saved accounts and servers (#181): whether it is a move at all, and what it closes. */
import type { Session } from "../types";

const normalize = (url: string) => url.trim().replace(/\/+$/, "");

/** `from` is the sign-in of this server user on this server, so choosing them is not a move. */
export function sameSignIn(from: Session | null, userId: string | undefined, serverUrl: string): boolean {
  return Boolean(from) && from!.userId === userId && normalize(from!.serverUrl) === normalize(serverUrl);
}

/** The sign-in without the profile it had open, so the TV asks who's watching. That profile is kept as the last used (#550). */
export function withoutProfile(session: Session): Session {
  return { ...session, profileId: undefined, profileToken: undefined, profileAvatar: undefined, profileIsChild: undefined, lastProfileId: session.profileId ?? session.lastProfileId };
}
