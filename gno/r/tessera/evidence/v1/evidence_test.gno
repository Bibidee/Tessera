package evidence

import (
	"testing"
	"time"

	"gno.land/p/nt/testutils/v0"
)

var (
	ownerA = testutils.TestAddress("issuerA")
	ownerB = testutils.TestAddress("issuerB")
	opA    = testutils.TestAddress("opA")
	rando  = testutils.TestAddress("rando")
)

func setTime(now int64) {
	ctx := testing.GetContext()
	ctx.Time = time.Unix(now, 0)
	testing.SetContext(ctx)
}

func aborts(f func()) bool { return revive(f) != nil }

const scope = "campus-1/2026-fall"

func TestIndependentIssuersAndLifecycle(cur realm, t *testing.T) {
	setTime(1000)
	testing.SetRealm(testing.NewUserRealm(ownerA))
	RegisterIssuer(cross(cur), "enrol", "University Registry", "enrolled")
	setTime(1000)
	testing.SetRealm(testing.NewUserRealm(ownerB))
	RegisterIssuer(cross(cur), "support", "Student Support Office", "needs-support")

	// namespace squatting and impersonation
	setTime(1000)
	testing.SetRealm(testing.NewUserRealm(rando))
	if !aborts(func() { RegisterIssuer(cross(cur), "enrol", "x", "enrolled") }) {
		t.Fatal("namespace taken must abort")
	}
	if !aborts(func() { Issue(cross(cur), "enrol", scope, "enrolled", "s-1", "", 0, 5000, "op1") }) {
		t.Fatal("self-assigned issuer privilege must abort")
	}
	setTime(1000)
	testing.SetRealm(testing.NewUserRealm(ownerB))
	if !aborts(func() { Issue(cross(cur), "enrol", scope, "enrolled", "s-1", "", 0, 5000, "op1") }) {
		t.Fatal("cross-issuer impersonation must abort")
	}
	if !aborts(func() { SetOperator(cross(cur), "enrol", opA, true) }) {
		t.Fatal("foreign operator management must abort")
	}

	// issuer A issues; kind not offered rejected
	setTime(1000)
	testing.SetRealm(testing.NewUserRealm(ownerA))
	if !aborts(func() { Issue(cross(cur), "enrol", scope, "needs-support", "s-1", "", 0, 5000, "opx") }) {
		t.Fatal("kind not offered must abort")
	}
	id := Issue(cross(cur), "enrol", scope, "enrolled", "s-1", "ref-9", 0, 5000, "op1")
	if again := Issue(cross(cur), "enrol", scope, "enrolled", "s-1", "ref-9", 0, 5000, "op1"); again != id {
		t.Fatal("idempotent retry must return original credential")
	}
	if Status("enrol", scope, "enrolled", "s-1", 1001) != StatusValid {
		t.Fatal("valid")
	}
	if Status("enrol", scope, "enrolled", "s-2", 1001) != StatusMissing {
		t.Fatal("wrong subject must be missing")
	}
	if Status("enrol", "other/scope", "enrolled", "s-1", 1001) != StatusMissing {
		t.Fatal("wrong scope must be missing")
	}
	if Status("enrol", scope, "enrolled", "s-1", 5000) != StatusExpired {
		t.Fatal("expired at boundary")
	}
	if CycleRef("enrol", scope, "enrolled", "s-1") != "ref-9" {
		t.Fatal("cycle ref")
	}

	// operator can issue, revoke; non-operator cannot
	SetOperator(cross(cur), "enrol", opA, true)
	setTime(1000)
	testing.SetRealm(testing.NewUserRealm(opA))
	id2 := Issue(cross(cur), "enrol", scope, "enrolled", "s-3", "", 0, 5000, "op2")
	Revoke(cross(cur), id2, "withdrawn")
	if Status("enrol", scope, "enrolled", "s-3", 1001) != StatusRevoked {
		t.Fatal("revoked")
	}
	setTime(1000)
	testing.SetRealm(testing.NewUserRealm(rando))
	if !aborts(func() { Revoke(cross(cur), id, "x") }) {
		t.Fatal("unauthorized revoke must abort")
	}

	// reissue after revoke creates a NEW id; old stays revoked forever
	setTime(1000)
	testing.SetRealm(testing.NewUserRealm(ownerA))
	id3 := Issue(cross(cur), "enrol", scope, "enrolled", "s-3", "", 0, 5000, "op3")
	if id3 == id2 || Status("enrol", scope, "enrolled", "s-3", 1001) != StatusValid {
		t.Fatal("reissue must produce fresh valid credential")
	}
	old, _ := GetCredential(id2)
	if !old.Revoked {
		t.Fatal("old credential must remain revoked")
	}
	nw, _ := GetCredential(id3)
	if nw.Supersedes != id2 {
		t.Fatal("supersedes link")
	}

	// not-yet-valid
	Issue(cross(cur), "enrol", scope, "enrolled", "s-4", "", 2000, 5000, "op4")
	if Status("enrol", scope, "enrolled", "s-4", 1500) != StatusNotYet {
		t.Fatal("not yet valid")
	}
	// bad expiry
	if !aborts(func() { Issue(cross(cur), "enrol", scope, "enrolled", "s-5", "", 0, 900, "op5") }) {
		t.Fatal("past expiry must abort")
	}
	if IssuerCount() != 2 || len(ListIssuers(0, 100)) != 2 {
		t.Fatal("listing")
	}
}

func TestIntermediaryRejected(cur realm, t *testing.T) {
	// Simulate a contract (not an EOA) as the immediate caller.
	testing.SetRealm(testing.NewCodeRealm("gno.land/r/evil/proxy"))
	if !aborts(func() { RegisterIssuer(cross(cur), "evil", "Evil", "x") }) {
		t.Fatal("intermediary realm must not register issuers")
	}
}
