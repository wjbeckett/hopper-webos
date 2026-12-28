/** The hardware switches under Settings → Playback → Advanced, and what each is until someone changes it. */
export const DEVICE_DEFAULTS: Record<string, unknown> = {
  "player.hdr_enabled": true,
  "player.dolby_vision_enabled": true,
  "player.dv_profile7_hdr10_fallback": false,
  "player.force_hdr_passthrough": false,
  "player.true_black_bars": false
};

/**
 * Gives every hardware switch the server didn't answer for a value: what this TV stored for it,
 * unless the server keeps that switch itself (`serverKeeps`), else its default. Force HDR Passthrough
 * and True Black Bars are never in the server read, so without this they showed Off after every
 * reopening of Settings, whatever was saved (#697).
 */
export function fillDeviceDefaults(resolved: Map<string, unknown>, local: Record<string, unknown>, serverKeeps: (key: string) => boolean) {
  for (const [key, fallback] of Object.entries(DEVICE_DEFAULTS)) {
    if (resolved.get(key) != null) continue;
    resolved.set(key, key in local && local[key] != null && !serverKeeps(key) ? local[key] : fallback);
  }
}
