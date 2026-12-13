# PROGRESS

**State (2026-12-13):** authoritative core built and verified locally; frontend, offline terminal, deployment NOT done.

Done: pinned toolchain bootstrap · canonical codec (Gno+TS, shared golden vectors) · checked accounting + ledger · evidence registry ·
entitlement kernel (fund/claim/reserve/redeem/release/expire/refund/pause/close, version activation) · compatibility registry with executed vectors ·
consumer realms A/B · native Render pages · mutation harness (22) · real-node e2e (59 steps) · fail-closed read-only verifier.

Not done (in order): web PWA (landing/explore/verify, creator, issuer, beneficiary identity+backup, voucher QR, provider terminal + IDB queue, consumer B web client) ·
benchmarks · Onyx/mainnet deployment scripts · browser e2e · CI run on GitHub.

Blockers needing the owner: network policy allow-list for Onyx/mainnet RPC + faucet; deployer key creation and faucet CAPTCHA; mainnet funds authorisation; DoraHacks submission.
