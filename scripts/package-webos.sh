#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

npm run build
mkdir -p release
rm -f release/*.ipk
# The second path bundles the companion-pairing JS service into the IPK.
PAIRING_DIR=services/pairing
if [[ "${HOPPER_VERSION:-}" =~ [^[:space:]] ]]; then
  SERVICE_STAGE=$(mktemp -d)
  trap 'rm -rf -- "$SERVICE_STAGE"' EXIT
  cp -R "$PAIRING_DIR" "$SERVICE_STAGE/pairing"
  PAIRING_DIR="$SERVICE_STAGE/pairing"
  node -e '
    const fs = require("node:fs");
    const file = process.argv[1];
    const metadata = JSON.parse(fs.readFileSync(file, "utf8"));
    metadata.hopperRelease = true;
    fs.writeFileSync(file, JSON.stringify(metadata));
  ' "$PAIRING_DIR/package.json"
  rm "$PAIRING_DIR/trailer.js" "$PAIRING_DIR/trailer.html"
fi
ares-package -o release dist "$PAIRING_DIR"

echo
echo "Created:"
ls -1 release/*.ipk
