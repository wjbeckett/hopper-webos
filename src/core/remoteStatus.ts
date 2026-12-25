/**
 * What the status pill says while this TV opens a title another device sent (#526), or nothing.
 * `components/RemoteStatus.tsx` draws it; nothing focuses it. A failure is an app notice instead.
 */
let current: string | null = null;
const listeners = new Set<(text: string | null) => void>();

export function setRemoteStatus(text: string | null) {
  if (text === current) return;
  current = text;
  listeners.forEach(listener => listener(text));
}

export const currentRemoteStatus = () => current;

export function subscribeRemoteStatus(listener: (text: string | null) => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The playback attempt this TV is opening to come into a group, while the server still lists the command. */
let joining: string | null = null;

export const setJoiningAttempt = (attemptId: string | null) => { joining = attemptId; };
export const joiningAttempt = () => joining;
