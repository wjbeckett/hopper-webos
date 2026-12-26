/**
 * What the status pill says while this TV opens a title another device sent (#526), or while screens
 * the viewer chose in the Devices picker are still on their way, or nothing.
 * `components/RemoteStatus.tsx` draws it; nothing focuses it. A failure is an app notice instead.
 */
let current: string | null = null;
let incoming: string | null = null;
let rooms: string | null = null;
const listeners = new Set<(text: string | null) => void>();

/** A title on its way to this TV says so before anything else. */
function show() {
  const text = incoming ?? rooms;
  if (text === current) return;
  current = text;
  listeners.forEach(listener => listener(text));
}

export function setRemoteStatus(text: string | null) {
  incoming = text;
  show();
}

export function setRoomsStatus(text: string | null) {
  rooms = text;
  show();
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
