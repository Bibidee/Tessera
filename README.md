# TESSERA — Fund a benefit. Protect a promise.

General-purpose, prefunded service entitlements on Gno.land: independent evidence establishes eligibility → the beneficiary owns a vested right → a provider accepts a voucher (offline-capable) → settlement pays reserved GNOT exactly once.
**Prototype. Unaudited. Not deployed to Onyx or mainnet yet — see [EVIDENCE.md](EVIDENCE.md) for exactly what is and is not proven.**

## Layout
`gno/p/tessera/{codec,accounting,compat,candidates}/v1` pure packages · `gno/r/tessera/{evidence,kernel,versions,consumer_a,consumer_b}/v1` realms ·
`packages/codec` TS mirror of the canonical codec · `packages/test-vectors` golden vector generators · `scripts/` bootstrap, verify, mutation.

## Reproduce
```
make bootstrap        # builds pinned gno v1.8.1 (verifies commit 296f29ac3)
make test             # gno lint + tests, TS typecheck + unit tests
make mutation         # removes 22 security checks one by one; every one must make tests fail
make verify-local     # real gnodev node, signed txs, real bank balances (59 steps)
make verify-onyx      # read-only; fails closed if unreachable / not deployed
```
Entrypoints take primitive arguments so they can be called with `gnokey maketx call` (DECISIONS #3). Public views: `gnokey query vm/qrender -data 'gno.land/r/tessera/kernel/v1:p/<programme>'`.

## Not yet built
Web app (PWA), provider terminal & offline queue, independent consumer web client, benchmarks, deployment tooling. Tracked in PROGRESS.md.
