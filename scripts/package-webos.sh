#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

npm run build
mkdir -p release
rm -f release/*.ipk
# The second path bundles the companion-pairing JS service into the IPK.
PAIRING_DIR=services/pairing
ares-package -o release dist "$PAIRING_DIR"

echo
echo "Created:"
ls -1 release/*.ipk
