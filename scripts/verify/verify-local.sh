#!/usr/bin/env bash
# make verify-local: throwaway keys + real gnodev node (chain id "dev") + full lifecycle e2e. LOCAL tier only.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
export PATH=${GNO_BIN:-/opt/gno-bin}:$PATH GNOROOT=${GNO_SRC:-/opt/gno-src/gno}
W=$(mktemp -d); export GNOHOME=$W/home; mkdir -p "$GNOHOME"
trap 'kill $NODE_PID 2>/dev/null || true; rm -rf "$W"' EXIT
ADDRS=()
for k in sponsor issuerA issuerB provA relay payoutA; do
  printf 'test1234\ntest1234\n' | gnokey add -home "$GNOHOME" -insecure-password-stdin "$k" >/dev/null 2>&1
  a=$(gnokey list -home "$GNOHOME" | grep -E "^[0-9]+\. $k " | sed -E 's/.*addr: (g1[a-z0-9]+).*/\1/')
  [ "$k" = payoutA ] || ADDRS+=(-add-account "$a=100000000000ugnot")
done
gnodev local -C "$ROOT/gno" -no-web -no-watch -empty-blocks -home "$GNOHOME" "${ADDRS[@]}" >"$W/node.log" 2>&1 &
NODE_PID=$!
for _ in $(seq 1 60); do curl -sf 127.0.0.1:26657/status >/dev/null && break; sleep 1; done
cd "$ROOT" && npx tsx scripts/verify/local-e2e.ts | tee evidence/local/e2e-latest.log
