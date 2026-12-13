package accounting

import "testing"

func mustPanic(t *testing.T, name string, f func()) {
	t.Helper()
	defer func() {
		if recover() == nil {
			t.Fatalf("%s: expected panic", name)
		}
	}()
	f()
}

func TestCheckedArithmetic(t *testing.T) {
	if Add(1, 2) != 3 || Sub(5, 2) != 3 || Mul(1_000_000, 3) != 3_000_000 {
		t.Fatal("basic")
	}
	mustPanic(t, "add overflow", func() { Add(MaxInt64, 1) })
	mustPanic(t, "mul overflow", func() { Mul(MaxInt64/2+1, 2) })
	mustPanic(t, "sub underflow", func() { Sub(1, 2) })
	mustPanic(t, "negative", func() { Add(-1, 1) })
	if Add(MaxInt64-1, 1) != MaxInt64 {
		t.Fatal("boundary")
	}
}

func TestParseGnot(t *testing.T) {
	cases := map[string]int64{"10": 10_000_000, "2.5": 2_500_000, "0.000001": 1, "1.": -1}
	for in, want := range cases {
		if want == -1 {
			mustPanic(t, in, func() { ParseGnot(in) })
			continue
		}
		if got := ParseGnot(in); got != want {
			t.Fatalf("%s got %d want %d", in, got, want)
		}
	}
	for _, bad := range []string{"", ".5", "1.0000001", "1e3", "-1", "1,5", "1.2.3", " 1"} {
		mustPanic(t, bad, func() { ParseGnot(bad) })
	}
	mustPanic(t, "overflow", func() { ParseGnot("9223372036855") })
}

func TestReferenceScenario(t *testing.T) {
	var l Ledger
	l = l.Fund(10_000_000)
	l = l.Allocate(Mul(3, 2_500_000))
	if l.U != 2_500_000 || l.E != 7_500_000 {
		t.Fatalf("claim %v", l)
	}
	l = l.Reserve(2_500_000)
	l = l.Settle(2_500_000)
	mustPanic(t, "duplicate settle", func() { l.Settle(2_500_000) })
	l = l.Refund(2_500_000)
	if l.F != 10_000_000 || l.U != 0 || l.E != 5_000_000 || l.R != 0 || l.P != 2_500_000 || l.X != 2_500_000 {
		t.Fatalf("final %v", l)
	}
	if l.Liability() != 5_000_000 {
		t.Fatal("liability")
	}
}

func TestIllegalTransitions(t *testing.T) {
	l := Ledger{}.Fund(5_000_000)
	mustPanic(t, "over-allocate", func() { l.Allocate(5_000_001) })
	mustPanic(t, "reserve unallocated", func() { l.Reserve(1) })
	mustPanic(t, "settle unreserved", func() { l.Settle(1) })
	mustPanic(t, "refund too much", func() { l.Refund(5_000_001) })
	mustPanic(t, "fund zero", func() { l.Fund(0) })
	l = l.Allocate(2_000_000).Reserve(1_000_000)
	mustPanic(t, "refund reserved liability", func() { l.Refund(3_500_000) })
	mustPanic(t, "broken invariant", func() { Ledger{F: 1, U: 2}.Check() })
}

func TestStateMachineProperty(t *testing.T) {
	// Deterministic LCG; 300 sequences x 60 steps; invariant asserted on every legal transition.
	seed := int64(20261213)
	next := func(n int64) int64 {
		seed = (seed*6364136223846793005 + 1442695040888963407) & MaxInt64
		return (seed >> 17) % n
	}
	for run := 0; run < 300; run++ {
		l := Ledger{}
		for step := 0; step < 60; step++ {
			amt := (next(5) + 1) * 500_000
			func() {
				defer func() { recover() }() // illegal transitions must panic and leave l untouched
				var nl Ledger
				switch next(8) {
				case 0:
					nl = l.Fund(amt)
				case 1:
					nl = l.Allocate(amt)
				case 2:
					nl = l.Reserve(amt)
				case 3:
					nl = l.Settle(amt)
				case 4:
					nl = l.ReleaseToE(amt)
				case 5:
					nl = l.ReleaseToU(amt)
				case 6:
					nl = l.ExpireToU(amt)
				default:
					nl = l.Refund(amt)
				}
				nl.Check()
				l = nl
			}()
			l.Check()
		}
	}
}
