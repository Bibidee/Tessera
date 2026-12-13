#!/usr/bin/env python3
"""S-07: targeted mutation checks. Each mutation removes one security-critical check in an isolated
COPY of the gno workspace; the relevant test package must then FAIL. Never deployed anywhere."""
import os, shutil, subprocess, sys, tempfile
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
M = [
 ("kernel", "r/tessera/kernel/v1/kernel.gno", 'if who != p.sponsor {\n\t\tfail("NOT_AUTHORIZED", "sponsor only")\n\t}\n\tsent :=', 'sent :=', "fund: sponsor-only check removed"),
 ("kernel", "r/tessera/kernel/v1/kernel.gno", 'if len(sent) != 1 || sent[0].Denom != Denom || sent[0].Amount <= 0 {', 'if false {', "fund: denom/amount check removed"),
 ("kernel", "r/tessera/kernel/v1/kernel.gno", 'if !prev.IsUserCall() {', 'if false {', "direct-call guard removed"),
 ("kernel", "r/tessera/kernel/v1/kernel.gno", 'if who != r.controller {', 'if false {', "redeem: controller check removed"),
 ("kernel", "r/tessera/kernel/v1/kernel.gno", 'if n >= r.settleBy {', 'if n > r.settleBy {', "redeem: deadline boundary shifted"),
 ("kernel", "r/tessera/kernel/v1/kernel.gno", 'if n < r.settleBy {\n\t\tfail("RESERVATION_STILL_LOCKED"', 'if false {\n\t\tfail("RESERVATION_STILL_LOCKED"', "release: early release allowed"),
 ("kernel", "r/tessera/kernel/v1/kernel.gno", 'if r.status == StatusSettled {\n\t\tfail("RESERVATION_ALREADY_SETTLED", "already settled")\n\t}', '', "redeem: replay marker removed"),
 ("kernel", "r/tessera/kernel/v1/kernel.gno", 'verifyBeneficiary(pub, msg, sigHex)\n\tdigest := codec.Sha256Hex(msg)\n\n\t// idempotent', 'digest := codec.Sha256Hex(msg)\n\n\t// idempotent', "claim: beneficiary signature check removed"),
 ("kernel", "r/tessera/kernel/v1/kernel.gno", 'if claims.Has(claimKey) {', 'if false {', "claim: one-per-cycle check removed"),
 ("kernel", "r/tessera/kernel/v1/kernel.gno", 'nl := p.ledger.Allocate(amount) // aborts INSUFFICIENT_UNALLOCATED', 'nl := p.ledger // no allocation', "claim: ledger movement removed"),
 ("kernel", "r/tessera/kernel/v1/kernel.gno", '!ed25519.Verify(r.termPub, msg, codec.DecodeHex(sigHex, 64))', 'false', "redeem: terminal receipt check removed"),
 ("kernel", "r/tessera/kernel/v1/kernel.gno", 'codec.VoucherCommit(runtime.ChainID(), cur.PkgPath(), r.programme, r.entitlement, r.provider, r.terminalID, ref, secret) != r.commitment', 'false', "redeem: commitment check removed"),
 ("kernel", "r/tessera/kernel/v1/kernel.gno", 'if !contains(v.providers, providerID) {', 'if false {', "reserve: frozen allowlist check removed"),
 ("kernel", "r/tessera/kernel/v1/kernel.gno", 'if e.status != StatusAvail {\n\t\tfail("UNIT_NOT_AVAILABLE", "entitlement is "+e.status)', 'if false {\n\t\tfail("UNIT_NOT_AVAILABLE", "entitlement is "+e.status)', "reserve: availability check removed"),
 ("kernel", "r/tessera/kernel/v1/kernel.gno", 'nl := p.ledger.Refund(amount)', 'nl := p.ledger.Refund(amount); _ = nl; nl = p.ledger', "refund: ledger debit removed"),
 ("kernel", "r/tessera/kernel/v1/kernel.gno", 'if !versions.IsApproved(manifestHash) {', 'if false {', "activate: compatibility gate removed"),
 ("kernel", "r/tessera/kernel/v1/kernel.gno", 'if versionID != p.activeVersion {', 'if false {', "claim: active-version check removed"),
 ("accounting", "p/tessera/accounting/v1/accounting.gno", 'if a > MaxInt64-b {\n\t\tpanic("OVERFLOW")\n\t}', '', "accounting: add overflow check removed"),
 ("accounting", "p/tessera/accounting/v1/accounting.gno", 'if sum != l.F {', 'if false {', "accounting: conservation check removed"),
 ("kernel", "r/tessera/versions/v1/versions.gno", 'return ok && r.state == StateApproved && r.evidence == EvidenceOnchain', 'return ok', "versions: approval ignores executed result"),
 ("evidence", "r/tessera/evidence/v1/evidence.gno", 'if !authorized(is, who) {\n\t\tpanic("NOT_AUTHORIZED: not issuer owner/operator")\n\t}\n\tif !containsKind', 'if !containsKind', "evidence: issue authorization removed"),
 ("evidence", "r/tessera/evidence/v1/evidence.gno", 'case c.revoked:\n\t\treturn StatusRevoked', 'case false:\n\t\treturn StatusRevoked', "evidence: revocation ignored"),
]
def run(pkg_dir):
    env = dict(os.environ, GNOROOT=os.environ.get("GNOROOT", "/opt/gno-src/gno"))
    r = subprocess.run(["gno", "test", "."], cwd=pkg_dir, env=env, capture_output=True, text=True)
    return r.returncode, r.stdout + r.stderr
# baseline must be green, otherwise "killed" is meaningless
for d in ("r/tessera/kernel/v1", "p/tessera/accounting/v1", "r/tessera/evidence/v1"):
    rc, out = run(os.path.join(ROOT, "gno", d))
    if rc != 0:
        print("BASELINE RED for", d); print(out[-2000:]); sys.exit(2)
survived = 0
for pkg, rel, old, new, name in M:
    tmp = tempfile.mkdtemp()
    shutil.copytree(os.path.join(ROOT, "gno"), os.path.join(tmp, "gno"))
    f = os.path.join(tmp, "gno", rel)
    s = open(f).read()
    if old not in s:
        print(f"ERROR   {name}: pattern not found"); survived += 1; shutil.rmtree(tmp); continue
    open(f, "w").write(s.replace(old, new, 1))
    d = {"kernel": "r/tessera/kernel/v1", "accounting": "p/tessera/accounting/v1", "evidence": "r/tessera/evidence/v1"}[pkg]
    rc, out = run(os.path.join(tmp, "gno", d))
    if rc == 0:
        print(f"SURVIVED {name}"); survived += 1
    else:
        print(f"KILLED   {name}")
    shutil.rmtree(tmp)
print(f"\n{len(M)-survived}/{len(M)} mutations killed")
sys.exit(1 if survived else 0)
