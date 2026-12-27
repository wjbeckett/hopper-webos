/** The remote's CH up and down keys (PageUp and PageDown): 1 for the next channel, -1 for the one before. */
export function channelKeyStep(event: { key: string; keyCode: number }): 1 | -1 | 0 {
  if (event.key === "PageUp" || event.key === "ChannelUp" || event.keyCode === 33) return 1;
  if (event.key === "PageDown" || event.key === "ChannelDown" || event.keyCode === 34) return -1;
  return 0;
}
