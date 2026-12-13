# TESSERA — see README for prerequisites. Gno toolchain: pinned v1.8.1 (scripts/bootstrap/bootstrap.sh)
export PATH := $(or $(GNO_BIN),/opt/gno-bin):$(PATH)
export GNOROOT ?= /opt/gno-src/gno
GNO_PKGS := p/tessera/codec/v1 p/tessera/accounting/v1 r/tessera/evidence/v1 r/tessera/kernel/v1 r/tessera/consumer_b/v1

.PHONY: bootstrap test test-gno test-ts vectors lint-gno mutation verify-local verify-onyx verify-mainnet e2e benchmark evidence

bootstrap:
	scripts/bootstrap/bootstrap.sh && scripts/bootstrap/seed-modcache.sh

vectors:
	npx tsx packages/test-vectors/gen.ts && npx tsx packages/test-vectors/gen-kernel.ts

lint-gno:
	@for p in $(GNO_PKGS) r/tessera/versions/v1 r/tessera/consumer_a/v1 p/tessera/compat/v1 p/tessera/candidates/v1; do (cd gno/$$p && gno lint .) || exit 1; done

test-gno: lint-gno
	@for p in $(GNO_PKGS); do echo "== $$p"; (cd gno/$$p && gno test .) || exit 1; done

test-ts:
	npm run typecheck && npm run test:ts

test: test-gno test-ts

mutation:
	python3 scripts/mutation/mutate.py

verify-local:
	scripts/verify/verify-local.sh

# Read-only; no wallet. Fails closed (non-zero) if unreachable, stale, wrong chain, or not deployed.
verify-onyx:
	npx tsx scripts/verify/verify-chain.ts onyx
verify-mainnet:
	npx tsx scripts/verify/verify-chain.ts mainnet

e2e:
	cd apps/web && npx vite build && (npx vite preview --port 4173 >/dev/null 2>&1 & echo $$! > /tmp/tessera-preview.pid); sleep 3; NODE_PATH=$$(npm root -g):$$PWD/node_modules node ../../scripts/verify/web-smoke.cjs; rc=$$?; kill $$(cat /tmp/tessera-preview.pid) 2>/dev/null; exit $$rc
benchmark:
	@echo "benchmark: NOT YET IMPLEMENTED — tracked in EVIDENCE.md"; exit 1
evidence:
	@echo "evidence/local is produced by verify-local; Onyx/mainnet evidence does not exist yet"; exit 1
