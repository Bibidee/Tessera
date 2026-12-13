# PROGRESS

**State (2026-12-13):** authoritative core built and verified locally; frontend, offline terminal, deployment NOT done.

Done: pinned toolchain bootstrap · canonical codec (Gno+TS, shared golden vectors) · checked accounting + ledger · evidence registry ·
entitlement kernel (fund/claim/reserve/redeem/release/expire/refund/pause/close, version activation) · compatibility registry with executed vectors ·
consumer realms A/B · native Render pages · mutation harness (22) · real-node e2e (59 steps) · fail-closed read-only verifier.

Web PWA (apps/web), built and smoke-tested in headless Chromium: landing, explore, programme, verify, help, identity (create / encrypted backup / restore, claim gated on backup),
claim signing + sponsor relay validator (emits exact gnokey command), funding command, benefits + provider choice + local-secret voucher + QR/manual code/print,
provider terminal (terminal key, PoP registration command, sync via ReservationRows, scan by manual code or camera/jsQR, atomic accept, settlement queue + Redeem command),
service worker offline cold reload, strict CSP. Evidence: `evidence/local/web-smoke.txt` (`node scripts/verify/web-smoke.cjs`).

NOT verified: the web flows against a live chain (browser -> gnodev) ; camera scanning on a real device; real airplane-mode test; screen-reader testing; independent consumer-B web client (only the realm exists);
creator/issuer web screens (operators use gnokey commands; documented). Anything touching Onyx/mainnet is BLOCKED.

Not done (in order): browser-to-chain e2e · consumer B web client · benchmarks · Onyx/mainnet deployment scripts · CI run on GitHub .
Re-run after the kernel read additions: local e2e 64/64 (incl. 5 new W-01 terminal-sync read steps), mutation 22/22 killed.

Blockers needing the owner: network policy allow-list for Onyx/mainnet RPC + faucet; deployer key creation and faucet CAPTCHA; mainnet funds authorisation; DoraHacks submission.
