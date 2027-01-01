# Split movies and episodes (#692)

Group files by the selected playback variant and ordered part index. Use the catalog duration for each part or its longest available copy. Reject incomplete timelines on supported servers. Preserve existing starts on older servers, for audiobooks and for shared or remote playback.

Silo stores one title bookmark. Resume lets the server choose the file. A phone launch without a position resumes too. Explicit starts use the title position after the existing rewind. Start Over opens part one at zero. The player maps file times to a single seek bar and translates seeks back to a file and offset. Stop each outgoing session once. Retry a refused transition at the requested part. Cancel recovery and pending seeks for the outgoing part during a transition. Back stops a resumed session at its returned position even while subtitle correction waits. Apply subtitle preferences to each incoming part and keep explicit Off across parts. Ignore duplicate end events and close a late session after leaving.

## Verification

The mocked player tests cover resume into part two, explicit phone and Keep Watching starts, outgoing recovery, per-part subtitles, progress, seeking back, an exact boundary, automatic advance, retry, late responses and legacy servers. On a live Silo server and LG TV, play a two-file movie and split episode across the boundary. Leave during part two, check Continue Watching, resume and compare the clock. Seek both ways and try Start Over. Confirm only the last part marks the title watched. Repeat with another edition and check audio, subtitles and the remote.
