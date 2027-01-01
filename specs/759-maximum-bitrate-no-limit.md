# #759 Maximum Bitrate No limit

On webOS 6, choosing No limit on a TV without its own Maximum Bitrate value reports that the server has no setting for it. Settings reads the effective value. It sends a scoped DELETE for the picker's null value. Silo reports the same absent value on both a scoped GET and a scoped DELETE when the addressed scope has no stored value. Deleting a local override also exposes a finite profile cap if one exists.

Silo's manifest defines `playback.max_bitrate_kbps` as nullable, with `profile_device` taking precedence over `profile`. An explicit JSON null means unlimited. Android TV's `TvSettingsScreen` sends the No limit choice through `setMaxBitrateKbps`. Its local store represents that with zero, and `ServerSettingsFlusher` turns it into JSON null before writing. It handles Use profile setting separately.

Hopper saves No limit with PUT and `{"value":null}`. Use profile setting deletes the device override. An already absent override counts as success only when DELETE returns Silo's specific missing scoped value problem. Other errors still reach the viewer. After a successful PUT, Hopper records the TV override immediately. Playback Reset waits for pending bitrate choices, clears the scoped override regardless of the cached source and refreshes the playback cap before the next choice. The effective read refreshes the row, its Custom badge and the cap for the next video.

The Settings tests cover both an inherited cap and an existing device override, reload, inheritance with an omitted effective entry, and a refused choice queued behind a successful save. The API tests cover the scope and JSON payload, the missing override, and server and transport errors. On the C1, set a finite profile cap, choose No limit with and without a device override, reopen Settings and confirm No limit is still selected, then choose Use profile setting and confirm the profile's cap returns.

Resolution shares the save and playback Reset queue. The Settings test delays a successful restore of the profile’s 4K setting, then checks that a refused 1080p save leaves inherited 4K visible and selected for playback.
