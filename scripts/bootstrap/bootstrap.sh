#!/usr/bin/env bash
# Builds pinned Gno v1.8.1 (commit 296f29ac3a70e2110bdc84c0975aa43625b31132) from source.
# The official release page publishes no binary assets reachable from the build sandbox, so we build the tagged
# source with Go >= 1.25.9 (auto-downloaded by GOTOOLCHAIN=auto) and verify the commit hash instead.
set -euo pipefail
GNO_TAG=v1.8.1
GNO_COMMIT=296f29ac3a70e2110bdc84c0975aa43625b31132
SRC=${GNO_SRC:-/opt/gno-src/gno}
BIN=${GNO_BIN:-/opt/gno-bin}
if [ ! -d "$SRC/.git" ]; then
  mkdir -p "$(dirname "$SRC")"
  git clone --depth 1 --branch "$GNO_TAG" https://github.com/gnolang/gno.git "$SRC"
fi
got=$(git -C "$SRC" rev-parse HEAD)
[ "$got" = "$GNO_COMMIT" ] || { echo "commit mismatch: $got != $GNO_COMMIT" >&2; exit 1; }
export GOTOOLCHAIN=auto GOBIN="$BIN"
mkdir -p "$BIN"
(cd "$SRC" && go install ./gnovm/cmd/gno ./gno.land/cmd/gnokey ./gno.land/cmd/gnoland)
echo "gno toolchain at $BIN from $GNO_TAG ($got)"
