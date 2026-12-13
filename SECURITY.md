# SECURITY

**Prototype, unaudited, small-value only.** No independent audit has been performed. Nothing here is legal/consumer-compliance advice.

## Reporting
Open a private security advisory on the GitHub repository (Security tab). Do not post exploits publicly.

## Model (summary)
- Authority is the Gno kernel. Browser/terminal state is never canonical.
- Operator actions require a *direct* user call (`cur.Previous().IsUserCall()`); intermediary contracts and `MsgRun` are rejected.
- Beneficiary actions are Ed25519-signed canonical bytes (domain `TESSERA-AUTH-V1`) binding chain id, kernel path, programme, version, cycle, subject, terms digest, nonce, expiry. A relay pays fees but cannot alter or forge them.
- Funds: integer ugnot, checked arithmetic, ledger `F=U+E+R+P+X`, bank balance ≥ liabilities asserted after every funding/refund/settlement. No admin sweep, no clawback. Sponsor can withdraw only `U`.
- Vouchers: bearer secret stays local; chain stores only a commitment. A copied voucher or cloned terminal can cause physical over-delivery; the chain pays exactly once.
- Evidence: an issuer attestation is not proof of a unique human. Public records are pseudonymous but linkable.

## Known limitations
No global offline double-spend prevention; terminal clock is a device assertion; browser storage may be evicted; lost beneficiary key without backup = lost access;
issuers can create alias subjects. Onyx/mainnet deployment has **not** been performed (see EVIDENCE.md).
