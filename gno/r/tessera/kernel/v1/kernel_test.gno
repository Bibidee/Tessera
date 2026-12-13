package kernel

import (
	"chain"
	"chain/banker"
	"strings"
	"testing"
	"time"

	"gno.land/p/nt/testutils/v0"
	"gno.land/r/tessera/evidence/v1"
)

var (
	sponsor  = testutils.TestAddress("sponsor")
	issuerA  = testutils.TestAddress("issuerA")
	issuerB  = testutils.TestAddress("issuerB")
	ctrlA    = testutils.TestAddress("providerA")
	ctrlB    = testutils.TestAddress("providerB")
	payoutA  = testutils.TestAddress("payoutA")
	payoutB  = testutils.TestAddress("payoutB")
	relay    = testutils.TestAddress("relay")
	rando    = testutils.TestAddress("rando")
	ten      = int64(10_000_000)
	unit     = int64(2_500_000)
)

func setTime(n int64) {
	ctx := testing.GetContext()
	ctx.Time = time.Unix(n, 0)
	testing.SetContext(ctx)
}

func mkProg(cur realm, id, title, service, summary string, c Config) {
	CreateProgramme(cross(cur), id, title, service, summary, c.Reimb, c.UnitsPerClaim, c.Cycle, c.ClaimStart, c.ClaimEnd, c.EntExpiry,
		c.AcceptWindow, c.SettleGrace, c.ProvidersCSV, c.Policy)
}

func balance(a address) int64 { return banker.NewReadonlyBanker().GetCoin(a, "ugnot") }

// abortsWith runs f and asserts it aborts with the given reason-code prefix.
func abortsWith(t *testing.T, code string, f func()) {
	t.Helper()
	r := revive(f)
	if r == nil {
		t.Fatalf("expected abort %s, call succeeded", code)
	}
	s, _ := r.(string)
	if s == "" {
		if e, ok := r.(error); ok {
			s = e.Error()
		}
	}
	if !strings.HasPrefix(s, code) {
		t.Fatalf("expected abort %s, got %v", code, r)
	}
}

func ledgerOK(t *testing.T, id string, f, u, e, r, p, x int64) {
	t.Helper()
	v := GetProgramme(id)
	if v.F != f || v.U != u || v.E != e || v.R != r || v.P != p || v.X != x {
		t.Fatalf("ledger got F%d U%d E%d R%d P%d X%d want F%d U%d E%d R%d P%d X%d", v.F, v.U, v.E, v.R, v.P, v.X, f, u, e, r, p, x)
	}
	if v.F != v.U+v.E+v.R+v.P+v.X {
		t.Fatal("conservation violated")
	}
	if balance(chain.PackageAddress("gno.land/r/tessera/kernel/v1")) < TotalLiabilities() {
		t.Fatal("bank balance below liabilities")
	}
}

func TestFullLifecycle(cur realm, t *testing.T) {
	setTime(1_000_000)
	realmAddr := cur.Address()
	// the harness keeps realm state across test functions but not bank balances: cover prior liabilities
	baseLiab := TotalLiabilities()
	testing.IssueCoins(realmAddr, chain.Coins{{"ugnot", baseLiab}})
	cfg := Config{Reimb: unit, UnitsPerClaim: 3, Cycle: "2026-fall", ClaimStart: 900_000, ClaimEnd: 2_000_000, EntExpiry: 3_000_000,
		AcceptWindow: 2_592_000, SettleGrace: 604_800, ProvidersCSV: "cafe-a,cafe-b", Policy: "enrol:enrolled+support:needs-support"}

	// --- setup: two independent issuers, two providers, terminal key ---
	testing.SetRealm(testing.NewUserRealm(issuerA))
	evidence.RegisterIssuer(cross(cur), "enrol", "University Registry", "enrolled")
	testing.SetRealm(testing.NewUserRealm(issuerB))
	evidence.RegisterIssuer(cross(cur), "support", "Student Support", "needs-support")
	testing.SetRealm(testing.NewUserRealm(ctrlA))
	RegisterProvider(cross(cur), "cafe-a", "Cafe A", payoutA)
	testing.SetRealm(testing.NewUserRealm(ctrlB))
	RegisterProvider(cross(cur), "cafe-b", "Cafe B", payoutB)

	// terminal PoP: wrong controller and bad proof rejected, then registered
	testing.SetRealm(testing.NewUserRealm(rando))
	abortsWith(t, "NOT_AUTHORIZED", func() { RegisterTerminal(cross(cur), "cafe-a", "term-1", fxTermPub, fxPoP) })
	testing.SetRealm(testing.NewUserRealm(ctrlA))
	abortsWith(t, "BAD_SIGNATURE", func() { RegisterTerminal(cross(cur), "cafe-a", "term-2", fxTermPub, fxPoP) })
	RegisterTerminal(cross(cur), "cafe-a", "term-1", fxTermPub, fxPoP)

	// --- P-02: invalid terms are rejected on chain ---
	testing.SetRealm(testing.NewUserRealm(sponsor))
	bad := cfg
	bad.Policy = "ghost:enrolled"
	abortsWith(t, "SCOPE_MISMATCH", func() { mkProg(cur, "campus-1", "Campus Support", "meal", "s", bad) })
	bad = cfg
	bad.UnitsPerClaim = 21
	abortsWith(t, "BAD_AMOUNT", func() { mkProg(cur, "campus-1", "Campus Support", "meal", "s", bad) })
	bad = cfg
	bad.ProvidersCSV = "nobody"
	abortsWith(t, "PROVIDER_NOT_ALLOWED", func() { mkProg(cur, "campus-1", "Campus Support", "meal", "s", bad) })
	bad = cfg
	bad.Policy = "enrol:enrolled+enrol:enrolled"
	abortsWith(t, "BAD_FIELD", func() { mkProg(cur, "campus-1", "Campus Support", "meal", "s", bad) })
	// intermediary contract cannot create/fund on a user's behalf
	testing.SetRealm(testing.NewCodeRealm("gno.land/r/evil/proxy"))
	abortsWith(t, "WRONG_CALLER", func() { mkProg(cur, "campus-1", "Campus Support", "meal", "s", cfg) })
	testing.SetRealm(testing.NewUserRealm(sponsor))
	mkProg(cur, "campus-1", "Campus Support", "meal", "fixture", cfg)
	if GetVersion("campus-1", "v1").TermsDigest != fxDigest {
		t.Fatalf("terms digest differs from TS: %s", GetVersion("campus-1", "v1").TermsDigest)
	}

	// --- P-03: funding guards ---
	testing.IssueCoins(sponsor, chain.Coins{{"ugnot", 50_000_000}})
	testing.SetOriginSend(chain.Coins{{"ugnot", ten}})
	testing.SetRealm(testing.NewUserRealm(rando))
	abortsWith(t, "NOT_AUTHORIZED", func() { Fund(cross(cur), "campus-1") })
	testing.SetRealm(testing.NewCodeRealm("gno.land/r/evil/proxy"))
	abortsWith(t, "WRONG_CALLER", func() { Fund(cross(cur), "campus-1") })
	testing.SetRealm(testing.NewUserRealm(sponsor))
	testing.SetOriginSend(chain.Coins{})
	abortsWith(t, "BAD_AMOUNT", func() { Fund(cross(cur), "campus-1") })
	testing.SetOriginSend(chain.Coins{{"uatom", ten}})
	abortsWith(t, "BAD_AMOUNT", func() { Fund(cross(cur), "campus-1") })
	// real funding: coins credited to the realm, then the call carries them as origin send
	testing.IssueCoins(realmAddr, chain.Coins{{"ugnot", ten}})
	testing.SetOriginSend(chain.Coins{{"ugnot", ten}})
	Fund(cross(cur), "campus-1")
	ledgerOK(t, "campus-1", ten, ten, 0, 0, 0, 0)

	// --- E-03: missing credentials deny; preview and claim agree ---
	if EligibilityPreview("campus-1", fxSubject) != "MISSING_CREDENTIAL" {
		t.Fatal("preview should deny")
	}
	testing.SetRealm(testing.NewUserRealm(relay))
	abortsWith(t, "MISSING_CREDENTIAL", func() { Claim(cross(cur), "campus-1", "v1", fxBenPub, fxClaimNonce, fxExp, fxClaimSig) })
	testing.SetRealm(testing.NewUserRealm(issuerA))
	enrolID := evidence.Issue(cross(cur), "enrol", "campus-1/2026-fall", "enrolled", fxSubject, "", 0, 2_500_000, "o1")
	testing.SetRealm(testing.NewUserRealm(relay))
	abortsWith(t, "MISSING_CREDENTIAL", func() { Claim(cross(cur), "campus-1", "v1", fxBenPub, fxClaimNonce, fxExp, fxClaimSig) })
	testing.SetRealm(testing.NewUserRealm(issuerB))
	evidence.Issue(cross(cur), "support", "campus-1/2026-fall", "needs-support", fxSubject, "", 0, 2_500_000, "o2")
	if EligibilityPreview("campus-1", fxSubject) != "ELIGIBLE" {
		t.Fatal("preview should be eligible")
	}
	// stale positive preview, then revocation => allocation fails
	testing.SetRealm(testing.NewUserRealm(issuerA))
	evidence.Revoke(cross(cur), enrolID, "withdrawn")
	testing.SetRealm(testing.NewUserRealm(relay))
	abortsWith(t, "REVOKED_CREDENTIAL", func() { Claim(cross(cur), "campus-1", "v1", fxBenPub, fxClaimNonce, fxExp, fxClaimSig) })
	testing.SetRealm(testing.NewUserRealm(issuerA))
	evidence.Issue(cross(cur), "enrol", "campus-1/2026-fall", "enrolled", fxSubject, "", 0, 2_500_000, "o3")

	// --- E-05/E-06: tampered signature fails; relay cannot alter fields ---
	testing.SetRealm(testing.NewUserRealm(relay))
	badSig := "00" + fxClaimSig[2:]
	abortsWith(t, "BAD_SIGNATURE", func() { Claim(cross(cur), "campus-1", "v1", fxBenPub, fxClaimNonce, fxExp, badSig) })
	abortsWith(t, "BAD_SIGNATURE", func() { Claim(cross(cur), "campus-1", "v1", fxBenPub, fxClaimNonce, fxExp+1, fxClaimSig) })
	abortsWith(t, "BAD_SIGNATURE", func() { Claim(cross(cur), "campus-1", "v1", fxBenPub, strings.Repeat("02", 16), fxExp, fxClaimSig) })

	// --- claim: 3 units, U->E; relay (not beneficiary) pays ---
	ids := Claim(cross(cur), "campus-1", "v1", fxBenPub, fxClaimNonce, fxExp, fxClaimSig)
	if ids != "campus-1.u1,campus-1.u2,campus-1.u3" {
		t.Fatalf("units %s", ids)
	}
	ledgerOK(t, "campus-1", ten, unit, 3*unit, 0, 0, 0)
	// E-07: identical retry returns the same ids, no second allocation
	if again := Claim(cross(cur), "campus-1", "v1", fxBenPub, fxClaimNonce, fxExp, fxClaimSig); again != ids {
		t.Fatal("retry must reconcile original ids")
	}
	ledgerOK(t, "campus-1", ten, unit, 3*unit, 0, 0, 0)

	// E-07: a *different* valid intent for the same subject/cycle must not allocate again
	abortsWith(t, "CLAIM_ALREADY_USED", func() { Claim(cross(cur), "campus-1", "v1", fxBenPub, strings.Repeat("09", 16), fxExp, fxClaim2Sig) })
	ledgerOK(t, "campus-1", ten, unit, 3*unit, 0, 0, 0)

	// K-06: provider outside the original frozen allowlist is rejected even with a valid signature
	testing.SetRealm(testing.NewUserRealm(ctrlB))
	RegisterProvider(cross(cur), "cafe-c", "Cafe C", payoutB)
	RegisterTerminal(cross(cur), "cafe-c", "term-c", fxTermPub, fxPopC)
	testing.SetRealm(testing.NewUserRealm(relay))
	abortsWith(t, "PROVIDER_NOT_ALLOWED", func() {
		Reserve(cross(cur), fxU3, "cafe-c", "term-c", fxR3cCommit, fxR3cNonce, 1, fxAcceptBy, fxSettleBy, fxExp, fxR3cSig)
	})

	// --- reserve guards ---
	testing.SetRealm(testing.NewUserRealm(ctrlA))
	SetAccepting(cross(cur), "cafe-a", false)
	testing.SetRealm(testing.NewUserRealm(relay))
	abortsWith(t, "PROVIDER_NOT_ALLOWED", func() {
		Reserve(cross(cur), fxU1, "cafe-a", "term-1", fxR1Commit, fxR1Nonce, 1, fxAcceptBy, fxSettleBy, fxExp, fxR1Sig)
	})
	testing.SetRealm(testing.NewUserRealm(ctrlA))
	SetAccepting(cross(cur), "cafe-a", true)
	testing.SetRealm(testing.NewUserRealm(relay))
	abortsWith(t, "BAD_SIGNATURE", func() {
		Reserve(cross(cur), fxU1, "cafe-b", "term-1", fxR1Commit, fxR1Nonce, 1, fxAcceptBy, fxSettleBy, fxExp, fxR1Sig)
	})
	rid := Reserve(cross(cur), fxU1, "cafe-a", "term-1", fxR1Commit, fxR1Nonce, 1, fxAcceptBy, fxSettleBy, fxExp, fxR1Sig)
	if rid != fxR1ID || ReserveID(fxU1, fxR1Commit) != fxR1ID {
		t.Fatal("reservation id")
	}
	ledgerOK(t, "campus-1", ten, unit, 2*unit, unit, 0, 0)
	if rows := ReservationRows("cafe-a", 0, 50); !strings.HasPrefix(rows, fxR1ID+",campus-1.u1,campus-1,term-1,1,"+fxR1Commit+",2500000,") || !strings.HasSuffix(rows, ",RESERVED") {
		t.Fatalf("terminal sync row: %s", rows)
	}
	if Reserve(cross(cur), fxU1, "cafe-a", "term-1", fxR1Commit, fxR1Nonce, 1, fxAcceptBy, fxSettleBy, fxExp, fxR1Sig) != rid {
		t.Fatal("reserve retry must be idempotent")
	}
	ledgerOK(t, "campus-1", ten, unit, 2*unit, unit, 0, 0)

	// --- K-04: a second reservation of an already RESERVED unit is rejected (no double liability) ---
	abortsWith(t, "UNIT_NOT_AVAILABLE", func() {
		Reserve(cross(cur), fxU1, "cafe-a", "term-1", fxR1bCommit, fxR1bNonce, 1, fxAcceptBy, fxSettleBy, fxExp, fxR1bSig)
	})
	ledgerOK(t, "campus-1", ten, unit, 2*unit, unit, 0, 0)

	// --- K-06: release before S rejected; sponsor cannot refund reserved/vested liability ---
	setTime(fxSettleBy - 1)
	abortsWith(t, "RESERVATION_STILL_LOCKED", func() { ReleaseExpiredReservation(cross(cur), rid) })
	testing.SetRealm(testing.NewUserRealm(sponsor))
	abortsWith(t, "INSUFFICIENT_UNALLOCATED", func() { RefundUnallocated(cross(cur), "campus-1", unit+1) })
	setTime(1_050_000)

	// --- K-07: redeem negatives ---
	testing.SetRealm(testing.NewUserRealm(rando))
	abortsWith(t, "WRONG_CALLER", func() { Redeem(cross(cur), rid, fxR1Ref, fxR1Secret, fxAccepted, fxAcceptNonce, fxR1Accept) })
	testing.SetRealm(testing.NewUserRealm(ctrlB))
	abortsWith(t, "WRONG_CALLER", func() { Redeem(cross(cur), rid, fxR1Ref, fxR1Secret, fxAccepted, fxAcceptNonce, fxR1Accept) })
	testing.SetRealm(testing.NewCodeRealm("gno.land/r/evil/proxy"))
	abortsWith(t, "WRONG_CALLER", func() { Redeem(cross(cur), rid, fxR1Ref, fxR1Secret, fxAccepted, fxAcceptNonce, fxR1Accept) })
	testing.SetRealm(testing.NewUserRealm(ctrlA))
	abortsWith(t, "INVALID_COMMITMENT", func() { Redeem(cross(cur), rid, fxR1Ref, strings.Repeat("cd", 32), fxAccepted, fxAcceptNonce, fxR1Accept) })
	abortsWith(t, "INVALID_COMMITMENT", func() { Redeem(cross(cur), rid, "ref-x", fxR1Secret, fxAccepted, fxAcceptNonce, fxR1Accept) })
	abortsWith(t, "BAD_SIGNATURE", func() { Redeem(cross(cur), rid, fxR1Ref, fxR1Secret, fxAccepted+1, fxAcceptNonce, fxR1Accept) })
	abortsWith(t, "BAD_SIGNATURE", func() { Redeem(cross(cur), rid, fxR1Ref, fxR1Secret, fxAccepted, fxAcceptNonce, fxR2Accept) })

	// --- K-07/K-08: exactly-once payout with real bank delta ---
	before := balance(payoutA)
	Redeem(cross(cur), rid, fxR1Ref, fxR1Secret, fxAccepted, fxAcceptNonce, fxR1Accept)
	if balance(payoutA)-before != unit {
		t.Fatalf("payout delta %d", balance(payoutA)-before)
	}
	ledgerOK(t, "campus-1", ten, unit, 2*unit, 0, unit, 0)
	abortsWith(t, "RESERVATION_ALREADY_SETTLED", func() { Redeem(cross(cur), rid, fxR1Ref, fxR1Secret, fxAccepted, fxAcceptNonce, fxR1Accept) })
	if balance(payoutA)-before != unit {
		t.Fatal("duplicate settlement moved funds")
	}
	if GetEntitlement(fxU1).Status != StatusSettled {
		t.Fatal("entitlement status")
	}

	// --- K-11: refund only U ---
	testing.SetRealm(testing.NewUserRealm(rando))
	abortsWith(t, "NOT_AUTHORIZED", func() { RefundUnallocated(cross(cur), "campus-1", unit) })
	testing.SetRealm(testing.NewUserRealm(sponsor))
	sb := balance(sponsor)
	RefundUnallocated(cross(cur), "campus-1", unit)
	if balance(sponsor)-sb != unit {
		t.Fatal("refund delta")
	}
	ledgerOK(t, "campus-1", ten, 0, 2*unit, 0, unit, unit)
	abortsWith(t, "INSUFFICIENT_UNALLOCATED", func() { RefundUnallocated(cross(cur), "campus-1", 1) })

	// --- P-05: pausing issuance leaves reserve/redeem usable ---
	SetIssuancePaused(cross(cur), "campus-1", true)
	setTime(1_002_000)
	testing.SetRealm(testing.NewUserRealm(relay))
	r2 := Reserve(cross(cur), fxU2, "cafe-a", "term-1", fxR2Commit, fxR2Nonce, 1, fxAcceptBy, fxSettleBy, fxExp, fxR2Sig)
	ledgerOK(t, "campus-1", ten, 0, unit, unit, unit, unit)

	// --- K-09: exactly S: settle rejects, release allowed; K-10 release returns to E ---
	setTime(fxSettleBy)
	testing.SetRealm(testing.NewUserRealm(ctrlA))
	abortsWith(t, "SETTLEMENT_WINDOW_CLOSED", func() { Redeem(cross(cur), r2, fxR2Ref, fxR2Secret, fxAccepted, fxAcceptNonce, fxR2Accept) })
	testing.SetRealm(testing.NewUserRealm(rando))
	ReleaseExpiredReservation(cross(cur), r2)
	ledgerOK(t, "campus-1", ten, 0, 2*unit, 0, unit, unit)
	abortsWith(t, "INVALID_COMMITMENT", func() { ReleaseExpiredReservation(cross(cur), r2) })
	if GetEntitlement(fxU2).Status != StatusAvail || GetReservation(r2).Status != StatusReleased {
		t.Fatal("release states")
	}

	// --- K-10: after entitlement expiry AVAILABLE -> U once, then refundable ---
	abortsWith(t, "RESERVATION_STILL_LOCKED", func() { ExpireEntitlement(cross(cur), fxU2) })
	setTime(3_000_000)
	ExpireEntitlement(cross(cur), fxU2)
	ExpireEntitlement(cross(cur), "campus-1.u3")
	abortsWith(t, "UNIT_NOT_AVAILABLE", func() { ExpireEntitlement(cross(cur), fxU2) })
	ledgerOK(t, "campus-1", ten, 2*unit, 0, 0, unit, unit)
	testing.SetRealm(testing.NewUserRealm(sponsor))
	RefundUnallocated(cross(cur), "campus-1", 2*unit)
	ledgerOK(t, "campus-1", ten, 0, 0, 0, unit, 3*unit)
	if TotalLiabilities() != baseLiab {
		t.Fatal("this programme must leave other programmes' liabilities untouched and its own at zero")
	}
}
