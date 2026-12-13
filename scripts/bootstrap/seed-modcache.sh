#!/usr/bin/env bash
# Seeds the gno module cache from the pinned v1.8.1 examples tree so `gno test` works without RPC access.
# These are the same sources deployed on-chain at that tag (gno.land/p/nt/...).
set -euo pipefail
SRC=${GNO_SRC:-/opt/gno-src/gno}
CACHE=${GNO_MODCACHE:-$HOME/.config/gno/pkg/mod}
for p in p/nt/avl/v0 p/nt/ufmt/v0 p/nt/testutils/v0 p/nt/uassert/v0 p/nt/urequire/v0 p/nt/ownable/v0 p/nt/seqid/v0 p/nt/mux/v0; do
  [ -d "$SRC/examples/gno.land/$p" ] || continue
  mkdir -p "$CACHE/gno.land/$p"
  cp -r "$SRC/examples/gno.land/$p/." "$CACHE/gno.land/$p/"
done
echo "seeded $CACHE"

# Marker files (.markers/<bech32 of pkgpath>) tell the loader a package is already cached.
TMPD=$(mktemp -d "$SRC/.marker-XXXX")
cat > "$TMPD/main.go" <<'GO'
package main

import (
	"fmt"
	"os"

	"github.com/gnolang/gno/gnovm/pkg/gnolang"
)

func main() {
	for _, p := range os.Args[1:] {
		fmt.Println(p, gnolang.DerivePkgBech32Addr(p).String())
	}
}
GO
mkdir -p "$CACHE/.markers"
paths=$(cd "$CACHE" && find gno.land -name gnomod.toml -printf '%h\n')
(cd "$SRC" && GOTOOLCHAIN=auto go run "$TMPD/main.go" $paths) | while read -r p addr; do : > "$CACHE/.markers/$addr"; done
rm -rf "$TMPD"
echo "markers written"
