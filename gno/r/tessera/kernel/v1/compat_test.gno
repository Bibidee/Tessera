package kernel

import (
	"chain"
	"strings"
	"testing"

	"gno.land/r/tessera/evidence/v1"
	"gno.land/r/tessera/versions/v1"
)

const goodManifest = "codec=v1;amount=exact-ugnot;deadline=A-before-S;dest=frozen"

// Second custom service (workshop supply) through the identical code paths, plus compatibility
// rejection/acceptance and future-only versioning (P-07, P-08, C-03..C-06).
func TestSecondProgrammeAndCompatibility(cur realm, t *testing.T) {
	setTime(1_000_000)
	realmAddr := cur.Address()
	w1 := Config{Reimb: 2_000_000, UnitsPerClaim: 2, Cycle: "w-1", ClaimStart: 900_000, ClaimEnd: 2_000_000, EntExpiry: 3_000_000,
		AcceptWindow: 2_592_000, SettleGrace: 604_800, ProvidersCSV: "cafe-d", Policy: "reg2:registered"}
	w2 := w1
	w2.Reimb, w2.UnitsPerClaim, w2.Cycle = 3_000_000, 1, "w-2"

	testing.SetRealm(testing.NewUserRealm(issuerA))
	evidence.RegisterIssuer(cross(cur), "reg2", "Makerspace Registry", "registered")
	testing.SetRealm(testing.NewUserRealm(ctrlA))
	RegisterProvider(cross(cur), "cafe-d", "Workshop Supplies", payoutA)
	RegisterTerminal(cross(cur), "cafe-d", "term-d", fxTermPub, fxPopD)
	testing.SetRealm(testing.NewUserRealm(sponsor))
	mkProg(cur, "work-1", "Workshop supplies", "workshop materials", "fixture", w1)
	if GetVersion("work-1", "v1").TermsDigest != fxWDigest1 {
		t.Fatal("work-1 v1 digest differs from TS")
	}
	testing.IssueCoins(realmAddr, chain.Coins{{"ugnot", 8_000_000 + TotalLiabilities()}})
	testing.SetOriginSend(chain.Coins{{"ugnot", 8_000_000}})
	Fund(cross(cur), "work-1")

	testing.SetRealm(testing.NewUserRealm(issuerA))
	evidence.Issue(cross(cur), "reg2", "work-1/w-1", "registered", fxSubject, "", 0, 2_500_000, "w1")
	evidence.Issue(cross(cur), "reg2", "work-1/w-2", "registered", fxSubject, "", 0, 2_500_000, "w2")
	testing.SetRealm(testing.NewUserRealm(relay))
	ids := Claim(cross(cur), "work-1", "v1", fxBenPub, strings.Repeat("15", 16), fxExp, fxWClaim1Sig)
	if ids != "work-1.u1,work-1.u2" {
		t.Fatalf("units %s", ids)
	}
	ledgerOK(t, "work-1", 8_000_000, 4_000_000, 4_000_000, 0, 0, 0)

	// C-03: bad candidate executed on chain and rejected with concrete expected/observed
	testing.SetRealm(testing.NewUserRealm(sponsor))
	badH := versions.Propose(cross(cur), "bad-v2", goodManifest)
	versions.EvaluateCandidate(cross(cur), badH)
	rec, _ := versions.GetRecord(badH)
	if rec.State != versions.StateRejected || rec.Evidence != versions.EvidenceOnchain || len(rec.Failures) < 2 {
		t.Fatalf("bad candidate must be rejected, got %s %v", rec.State, rec.Failures)
	}
	if !strings.Contains(rec.Reason, "expected 2500000 observed 2000000") {
		t.Fatalf("reason must show expected vs observed: %s", rec.Reason)
	}
	// C-05: activation rejects failed / unknown manifests and non-sponsors
	abortsWith(t, "INCOMPATIBLE_MANIFEST", func() { mkAct(cur, "work-1", "v2", badH, w2) })
	abortsWith(t, "INCOMPATIBLE_MANIFEST", func() { mkAct(cur, "work-1", "v2", strings.Repeat("0", 64), w2) })
	abortsWith(t, "INCOMPATIBLE_MANIFEST", func() { versions.Propose(cross(cur), "arbitrary-client", goodManifest) })

	// C-04: corrected candidate passes the identical vectors
	okH := versions.Propose(cross(cur), "corrected-v2", goodManifest)
	if versions.IsApproved(okH) {
		t.Fatal("must not be approved before executed evaluation")
	}
	versions.EvaluateCandidate(cross(cur), okH)
	rec, _ = versions.GetRecord(okH)
	if rec.State != versions.StateApproved || len(rec.Failures) != 0 || rec.VectorHash == "" {
		t.Fatal("corrected candidate must pass")
	}
	if bad, _ := versions.GetRecord(badH); bad.VectorHash != rec.VectorHash {
		t.Fatal("both candidates must run the identical vector set")
	}
	testing.SetRealm(testing.NewUserRealm(rando))
	abortsWith(t, "NOT_AUTHORIZED", func() { mkAct(cur, "work-1", "v2", okH, w2) })
	testing.SetRealm(testing.NewUserRealm(sponsor))
	mkAct(cur, "work-1", "v2", okH, w2)
	if GetProgramme("work-1").ActiveVersion != "v2" || GetVersion("work-1", "v2").TermsDigest != fxWDigest2 {
		t.Fatal("v2 active with TS-identical digest")
	}

	// P-07: future claims only. Old-version intents are refused; v1 units keep original terms.
	testing.SetRealm(testing.NewUserRealm(relay))
	abortsWith(t, "INCOMPATIBLE_MANIFEST", func() { Claim(cross(cur), "work-1", "v1", fxBenPub, strings.Repeat("16", 16), fxExp, fxWClaim1Sig) })
	// C-06: a v1 unit still reserves/settles under v1 terms (2.0 GNOT) after v2 is active
	testing.SetRealm(testing.NewUserRealm(relay))
	setTime(1_002_000)
	rid := Reserve(cross(cur), "work-1.u1", "cafe-d", "term-d", fxWCommit, fxWResNonce, 1, fxAcceptBy, fxSettleBy, fxExp, fxWResSig)
	if rid != fxWRID || GetEntitlement("work-1.u1").Version != "v1" || GetEntitlement("work-1.u1").Amount != 2_000_000 {
		t.Fatal("v1 unit must keep original version and amount")
	}
	// v2 issuance: different amount, same kernel
	ids2 := Claim(cross(cur), "work-1", "v2", fxBenPub, strings.Repeat("16", 16), fxExp, fxWClaim2Sig)
	if ids2 != "work-1.u3" || GetEntitlement("work-1.u3").Amount != 3_000_000 {
		t.Fatalf("v2 claim %s", ids2)
	}
	ledgerOK(t, "work-1", 8_000_000, 1_000_000, 5_000_000, 2_000_000, 0, 0)
	setTime(1_050_000)
	testing.SetRealm(testing.NewUserRealm(ctrlA))
	before := balance(payoutA)
	Redeem(cross(cur), rid, fxWRef, fxWSecret, fxAccepted, fxAcceptNonce, fxWAccept)
	if balance(payoutA)-before != 2_000_000 {
		t.Fatal("old reservation must settle exactly its original 2.0 GNOT")
	}
	ledgerOK(t, "work-1", 8_000_000, 1_000_000, 5_000_000, 0, 2_000_000, 0)
}

func mkAct(cur realm, id, ver, manifest string, c Config) {
	ActivateVersion(cross(cur), id, ver, manifest, c.Reimb, c.UnitsPerClaim, c.Cycle, c.ClaimStart, c.ClaimEnd, c.EntExpiry,
		c.AcceptWindow, c.SettleGrace, c.ProvidersCSV, c.Policy)
}
