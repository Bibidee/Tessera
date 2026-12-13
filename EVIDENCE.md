# EVIDENCE

Status vocabulary: `PASS`, `FAIL`, `BLOCKED`, `NOT RUN`, `NOT APPLICABLE`. Tiers: **UNIT** (Gno VM test harness), **LOCAL** (real `gnodev` node, signed txs, real bank),
**TESTNET** (Onyx), **MAINNET**. Nothing below is claimed beyond its tier. Toolchain: Gno `v1.8.1` @ `296f29ac3a70e2110bdc84c0975aa43625b31132` built from source; Go 1.25.9; Node 22.
Tested commit: see `git log` (evidence refreshed at each commit). Environment: cloud sandbox whose network policy **blocks** `rpc.onyx.testnets.gno.land`, `rpc.gno.land`, `docs.gno.land`, `faucet.gno.land`.

## Headline
| Gate | Status | Why |
|---|---|---|
| G0 feasibility | **PARTIAL** | F-01/02/03/04/07 PASS (UNIT+LOCAL). F-05 (Adena/RPC), F-06 (PWA offline), F-08/F-09 (Onyx preflight, deployer key) NOT RUN / BLOCKED |
| G1 kernel | **PASS (LOCAL/UNIT)** for the items listed below; benchmarks (S-05/06) NOT RUN |
| G2 continuity | **PARTIAL** — compat comparator + consumer B realm read PASS; independent consumer B *web client* NOT BUILT |
| G3 offline | **NOT RUN** — terminal PWA/IDB queue not built; chain-side release/settle windows PASS |
| G4 UX | **NOT RUN** — no frontend yet |
| G5 Onyx / G6 mainnet | **BLOCKED** — sandbox network policy denies the hosts; no deployer key/funds; owner actions required (see below). **Nothing deployed anywhere.** |

## Commands
| Command | Result (this commit) | Output |
|---|---|---|
| `make test` | PASS: 5 Gno packages `ok` (codec, accounting, evidence, kernel, consumer_b) + 11 TS tests | `evidence/local/test-results.txt` |
| `make mutation` | PASS: 22/22 mutations killed, baseline verified green first | `evidence/local/mutation.txt` |
| `make verify-local` | PASS: 64/64 steps on a real node (chain `dev`) | `evidence/local/e2e-latest.log` |
| `make verify-onyx` / `verify-mainnet` | exits 1 (fail-closed): RPC unreachable from this sandbox, paths not deployed | run it to reproduce |
| `make e2e` (browser smoke: 5 widths, identity backup, SW offline reload) | PASS locally, static preview only, no chain; `evidence/local/web-smoke.txt` | `scripts/verify/web-smoke.cjs` |
| `make benchmark`, `make evidence` | exit 1 deliberately: NOT IMPLEMENTED | — |

## Requirement ledger
| ID | Status | Tier | Evidence / note |
|---|---|---|---|
| F-01 pinned toolchain | PASS | LOCAL | commit hash verified by `scripts/bootstrap`; release CHECKSUMS asset not retrievable (DECISIONS #1) |
| F-02 funding/payout, malicious intermediary | PASS | UNIT+LOCAL | e2e F-02a/b/P-03c/K-07d: real `MsgRun` rejected `WRONG_CALLER`; exact bank deltas |
| F-03 browser Ed25519 verified in VM | PASS | UNIT+LOCAL | Node WebCrypto signatures verify in Gno over byte-identical canonical bytes; wrong key/tamper/cross-action fail. `gas`: see `gno test -v` (`--- GAS`) — benchmark table NOT RUN. *Node WebCrypto, not an actual browser engine* |
| F-04 cross-realm | PASS | UNIT | kernel imports evidence+versions; consumer_b reads live kernel; no cycles |
| F-05 Adena / RPC / CORS | NOT RUN | — | no wallet, no public RPC reachable |
| F-06 PWA offline | NOT RUN | — | not built |
| F-07 bad/corrected candidate executed | PASS | UNIT+LOCAL | e2e C-03c shows `expected 2500000 observed 2000000`; corrected passes identical vectors |
| F-08/F-09 Onyx preflight, deployer | BLOCKED | — | network policy; owner must create/secure deployer key |
| P-01..P-04, P-06, P-07 | PASS | LOCAL | e2e steps of the same IDs |
| P-05 pause stops new claims, reserve/redeem continue | PASS | UNIT | `TestFullLifecycle` (pause then reserve). Close path shares the guard but is not separately tested |
| P-08 second custom programme, same codepaths | PASS | UNIT | `TestSecondProgrammeAndCompatibility` (workshop supply, v1→v2). Not run on LOCAL e2e |
| P-09 distinct roles | PARTIAL | LOCAL | distinct sponsor, 2 issuers, provider, relay, beneficiary key, terminal key; **two providers not exercised on LOCAL** |
| P-10 share link/QR/export | NOT RUN | — | no UI |
| E-01 independent issuers | PASS | UNIT+LOCAL | |
| E-02 policy truth table | PARTIAL | UNIT | AND/OR (DNF) exercised via 2-leaf AND; full truth table/threshold NOT RUN |
| E-03 preview vs claim, stale preview + revocation | PASS | UNIT+LOCAL | revocation case in UNIT only |
| E-04 wrong scope/subject/expired/revoked/not-yet-valid | PARTIAL | UNIT | evidence-level tests; kernel-level mostly via missing/revoked |
| E-05 sponsored claim, relay cannot alter | PASS | LOCAL | beneficiary has no account; relay pays |
| E-06 canonical vectors | PASS | UNIT | cross-network/version replay: domain includes chain id + kernel path; replay *tests* across chains NOT RUN |
| E-07 duplicate/idempotent claims | PASS | LOCAL | issuer cycleRef uniqueness path implemented, **not tested** |
| E-08 revocation after vesting cannot confiscate | NOT RUN | | by construction only |
| E-09 encrypted key backup/restore | NOT RUN | | no client yet |
| E-10 credential management screens | NOT RUN | | no UI |
| K-01 checked arithmetic | PASS | UNIT | int64 boundaries; counter exhaustion/mixed denom partial |
| K-02 conservation | PASS | UNIT+LOCAL | asserted every step; unsolicited-send separation not tested |
| K-03/K-04 reserve, no double liability | PASS | UNIT+LOCAL | simultaneity is sequential only (no concurrent-block test) |
| K-05 terminal PoP, frozen snapshot | PARTIAL | | PoP PASS; "new terminal does not inherit old reservation" NOT RUN |
| K-06 protection until S | PASS | LOCAL | provider self-suspension covered in UNIT |
| K-07/K-08 exactly-once redeem | PASS | LOCAL | rollback-on-failed-payout NOT separately tested |
| K-09 deadline boundaries (exactly S) | PASS | UNIT+LOCAL | |
| K-10 release/expire once | PASS | UNIT+LOCAL | |
| K-11 refund only U | PASS | UNIT+LOCAL | |
| K-12 permissionless recovery | PASS | LOCAL | |
| K-13 randomized state machine | PARTIAL | UNIT | 300 seeded sequences × 60 steps on the **ledger** only, not the whole kernel |
| K-14 cross-realm security review | PARTIAL | | forged-caller/intermediary tests PASS; no independent review |
| C-01 two independent consumers | PARTIAL | UNIT | two consumer *realms* exist (A: not tested, B: tested); no independent web client |
| C-02 restore in B + new reservation | NOT RUN | | |
| C-03/C-04/C-05/C-06 | PASS | UNIT+LOCAL | note: evidence type `ONCHAIN_EXECUTED` |
| C-07/C-08 | PARTIAL | | gnokey path used throughout LOCAL; adversarial vector set minimal |
| O-01..O-13 | NOT RUN | | terminal/offline client not built (chain side of O-10: A/S/S-boundary PASS) |
| UX-01..UX-09 | NOT RUN | | |
| S-01 audit/lockfile/secret scan | PARTIAL | | lockfile present; no `npm audit` review, no secret scan run |
| S-07 mutation checks | PASS | UNIT | 22/22 |
| S-05/S-06 benchmarks | NOT RUN | | |
| S-08 read-only verifier | PASS | LOCAL | fails closed; verified against local; Onyx unreachable |
| D-01..D-10 | BLOCKED / NOT RUN | | nothing deployed |

## Release decision (template)
```
Release commit / tag:               see git log (no tag)
Gno toolchain / chain IDs:          v1.8.1 296f29ac3 / local "dev" only
Onyx deployer / mainnet address:    NONE — no deployer key created
Active package paths:               none on Onyx/mainnet. Local only.
Gates:                              G0 partial, G1 PASS(local), G2 partial, G3 NOT RUN, G4 NOT RUN, G5 BLOCKED, G6 BLOCKED
Mainnet actions exercised:          none
Physical-device / external users:   none
Decision:                           BLOCKED — not screening-ready, not mainnet-ready, not submitted
```
