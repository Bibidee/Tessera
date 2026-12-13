# DECISIONS

Deviations from, and judgement calls within, the specification. Newest last.

1. **Gno toolchain built from the tagged source.** Tag `v1.8.1` resolves to `296f29ac3a70e2110bdc84c0975aa43625b31132` (matches the spec).
   The release page exposed no downloadable `CHECKSUMS` asset from the build sandbox (404), so `scripts/bootstrap/bootstrap.sh` builds
   `gno`, `gnokey`, `gnoland` (and `gnodev` from `contribs/`) from source with Go 1.25.9 and **verifies the commit hash** instead of binary checksums.
2. **Namespace placeholder.** Packages are `gno.land/{p,r}/tessera/...`. A real network requires the deployer's registered namespace
   (or `g1…` address namespace). The deploy script (not yet written) must remap paths; source hashes will then differ by that path only.
3. **Primitive-argument entrypoints.** Gno forbids allocating another realm's struct types, and `gnokey maketx call` can only pass primitives.
   Therefore `CreateProgramme`/`ActivateVersion` take 15 primitives; `Config` is internal. (Found by a failing cross-realm test.)
4. **Direct-call guard is `cur.Previous().IsUserCall()`**, not `runtime.AssertOriginCall()`. The latter counts call frames, so under the unit-test
   harness every guarded call (and every negative test wrapped in `revive`) would fail for the wrong reason. `IsUserCall` is the documented spec
   semantics, is false for intermediary contracts and for `MsgRun`, and was confirmed against a real node (MsgRun rejected, `WRONG_CALLER`).
5. **Policy grammar** is disjunctive normal form: `issuer:kind+issuer:kind;issuer:kind` (groups separated by `;`, leaves by `+`), bounded to 4 groups / 16 leaves,
   duplicate leaves in a group rejected. A k-of-n threshold is expressed by the client builder as the equivalent DNF (bounded). Distinct-issuer counting follows from distinct leaves.
6. **Reservation id** = `r-` + first 24 hex of SHA-256(`entitlementId|commitment`): deterministic, so clients know it before submitting and retries are idempotent.
   The bearer secret never enters a transaction until redemption.
7. **Subject id** = `s-` + first 32 hex of SHA-256(ed25519 public key).
8. **Compatibility** is executed on chain against statically imported pure candidates (`bad-v2`, `corrected-v2`). Only manifests whose executed result passed are `IsApproved`.
   This is a bounded comparator, not a certification of arbitrary client code.
9. **Local harness quirks recorded:** `gnodev` needs `-empty-blocks` for chain time to advance; the unit-test harness keeps realm state but not bank balances across test
   functions (tests top the realm up to cover prior liabilities).
