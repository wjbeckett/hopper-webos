#!/usr/bin/env bash
# Make brand/out/promo/hopper-teaser.gif: the startup animation from index.html, then a tagline,
# the tiles hopping twice and a fade back to the empty stage, so it loops. 960x540, 8 s, 25 fps.
#
# Needs Google Chrome, perl and Node 20 or later (Node 20 needs --experimental-websocket, passed
# below). The two encoder packages (gifenc, pngjs) are installed into a temporary folder, not the
# project. Run from anywhere: brand/promo/make-teaser.sh
set -euo pipefail

PROMO="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$PROMO/../.." && pwd)"
OUT="$ROOT/brand/out/promo/hopper-teaser.gif"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# 1. The splash from index.html plus the GIF-only tagline, hops and fade (teaser-page.pl).
perl "$PROMO/teaser-page.pl" < "$ROOT/index.html" > "$TMP/teaser.html"

# 2. One frame every 40 ms, with every animation paused at that time, at half size.
REPO="$ROOT" node --experimental-websocket --no-warnings "$PROMO/capture.mjs" "$TMP/teaser.html" "$TMP/frames" every:40:8000 --scale=0.5

# 3. Encode: one shared palette, a fixed light grain against banding, and only changed pixels after
#    the first frame.
cp "$PROMO/encode.mjs" "$TMP/encode.mjs"
(cd "$TMP" && npm init -y >/dev/null && npm install --silent --no-audit --no-fund --cache "$TMP/npm-cache" gifenc@1 pngjs@7 >/dev/null)
mkdir -p "$(dirname "$OUT")"
node "$TMP/encode.mjs" "$TMP/frames" "$OUT" 40
echo "Wrote ${OUT#$ROOT/}"
