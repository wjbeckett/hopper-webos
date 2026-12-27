import { ApiError, PlainError } from "../api/errors";
import type { HouseholdManager } from "../api/silo";

// Port of Android HouseholdManagementSession's re-prompt. A profile token holds
// only while the account's access rules stay as they were, so saving a limit, a
// PIN or an allowed title can leave the primary profile's token stale. The next
// call then asks for the PIN again and is sent once more.

export const MANAGER_PIN_NEEDED = "Enter the primary profile's PIN to manage profiles.";

/** The viewer closed the PIN question: nothing more should be sent for what they were doing. */
export class ManagerPinCancelled extends PlainError {
  constructor() { super(MANAGER_PIN_NEEDED); }
}

/** The server wants the manager's PIN proved again. */
export function needsManagerPin(cause: unknown): boolean {
  return cause instanceof ApiError && cause.status === 403
    && (cause.code === "profile_verification_required" || cause.code === "profile_unverified");
}

export type ManagerRun = <T>(call: (manager: HouseholdManager) => Promise<T>) => Promise<T>;

/**
 * `current` is the manager in use, and `reverify` asks for the PIN, resolving to
 * the renewed manager or null when the viewer cancels. Calls that fail together
 * share one question.
 */
export function managerRunner(
  current: () => HouseholdManager | null,
  reverify: (stale: HouseholdManager) => Promise<HouseholdManager | null>
): ManagerRun {
  let asking: Promise<HouseholdManager | null> | null = null;
  return async call => {
    const used = current();
    if (!used) throw new ManagerPinCancelled();
    try {
      return await call(used);
    } catch (cause) {
      if (!needsManagerPin(cause)) throw cause;
      let renewed = current();
      // Work left over from a Manage session that has ended is dropped, not sent again in the next one.
      if (renewed?.session !== used.session) throw new ManagerPinCancelled();
      // Another call may have renewed it while this one was on its way.
      if (renewed === used) {
        asking ??= reverify(used).finally(() => { asking = null; });
        renewed = await asking;
      }
      if (!renewed || renewed.session !== used.session) throw new ManagerPinCancelled();
      return call(renewed);
    }
  };
}
