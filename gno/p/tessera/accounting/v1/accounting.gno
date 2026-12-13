// Package accounting provides checked int64 ugnot arithmetic and the
// per-programme ledger with the TESSERA conservation invariant
//
//	F = U + E + R + P + X     (all >= 0)
//
// F cumulative funding, U unallocated, E vested-unreserved, R reserved,
// P paid out, X refunded to the sponsor.
package accounting

const MaxInt64 = 1<<63 - 1

// Add returns a+b or panics with OVERFLOW / BAD_AMOUNT.
func Add(a, b int64) int64 {
	if a < 0 || b < 0 {
		panic("BAD_AMOUNT")
	}
	if a > MaxInt64-b {
		panic("OVERFLOW")
	}
	return a + b
}

// Sub returns a-b, panicking when the result would be negative.
func Sub(a, b int64) int64 {
	if a < 0 || b < 0 {
		panic("BAD_AMOUNT")
	}
	if b > a {
		panic("INSUFFICIENT")
	}
	return a - b
}

// Mul returns a*b with overflow detection.
func Mul(a, b int64) int64 {
	if a < 0 || b < 0 {
		panic("BAD_AMOUNT")
	}
	if a == 0 || b == 0 {
		return 0
	}
	if a > MaxInt64/b {
		panic("OVERFLOW")
	}
	return a * b
}

// ParseGnot parses a decimal GNOT string (<= 6 decimals) into ugnot using only integer arithmetic.
func ParseGnot(s string) int64 {
	if len(s) == 0 || len(s) > 20 {
		panic("BAD_AMOUNT")
	}
	var whole, frac int64
	var fracDigits int
	seenDot := false
	digits := 0
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case c == '.':
			if seenDot || digits == 0 {
				panic("BAD_AMOUNT")
			}
			seenDot = true
		case c >= '0' && c <= '9':
			d := int64(c - '0')
			digits++
			if seenDot {
				fracDigits++
				if fracDigits > 6 {
					panic("BAD_AMOUNT")
				}
				frac = frac*10 + d
			} else {
				whole = Add(Mul(whole, 10), d)
			}
		default:
			panic("BAD_AMOUNT")
		}
	}
	if seenDot && fracDigits == 0 {
		panic("BAD_AMOUNT")
	}
	for fracDigits < 6 {
		frac *= 10
		fracDigits++
	}
	return Add(Mul(whole, 1_000_000), frac)
}

// Ledger is the per-programme liability record. Value type; copy on read.
type Ledger struct {
	F, U, E, R, P, X int64
}

// Check panics unless the conservation invariant holds and all fields are >= 0.
func (l Ledger) Check() {
	if l.F < 0 || l.U < 0 || l.E < 0 || l.R < 0 || l.P < 0 || l.X < 0 {
		panic("LEDGER: negative")
	}
	sum := Add(Add(Add(l.U, l.E), Add(l.R, l.P)), l.X)
	if sum != l.F {
		panic("LEDGER: F != U+E+R+P+X")
	}
}

// Liability is the amount the realm must hold in the bank for this programme: U+E+R.
func (l Ledger) Liability() int64 { return Add(Add(l.U, l.E), l.R) }

func (l Ledger) Fund(d int64) Ledger {
	if d <= 0 {
		panic("BAD_AMOUNT")
	}
	l.F, l.U = Add(l.F, d), Add(l.U, d)
	l.Check()
	return l
}

// Allocate moves U -> E.
func (l Ledger) Allocate(amt int64) Ledger {
	if amt <= 0 {
		panic("BAD_AMOUNT")
	}
	if l.U < amt {
		panic("INSUFFICIENT_UNALLOCATED")
	}
	l.U, l.E = l.U-amt, Add(l.E, amt)
	l.Check()
	return l
}

// Reserve moves E -> R.
func (l Ledger) Reserve(amt int64) Ledger {
	if amt <= 0 || l.E < amt {
		panic("UNIT_NOT_AVAILABLE")
	}
	l.E, l.R = l.E-amt, Add(l.R, amt)
	l.Check()
	return l
}

// Settle moves R -> P.
func (l Ledger) Settle(amt int64) Ledger {
	if amt <= 0 || l.R < amt {
		panic("INSUFFICIENT_RESERVED")
	}
	l.R, l.P = l.R-amt, Add(l.P, amt)
	l.Check()
	return l
}

// ReleaseToE moves R -> E (reservation expired, entitlement still valid).
func (l Ledger) ReleaseToE(amt int64) Ledger {
	if amt <= 0 || l.R < amt {
		panic("INSUFFICIENT_RESERVED")
	}
	l.R, l.E = l.R-amt, Add(l.E, amt)
	l.Check()
	return l
}

// ReleaseToU moves R -> U (reservation expired after the entitlement expired).
func (l Ledger) ReleaseToU(amt int64) Ledger {
	if amt <= 0 || l.R < amt {
		panic("INSUFFICIENT_RESERVED")
	}
	l.R, l.U = l.R-amt, Add(l.U, amt)
	l.Check()
	return l
}

// ExpireToU moves E -> U (unreserved entitlement expired).
func (l Ledger) ExpireToU(amt int64) Ledger {
	if amt <= 0 || l.E < amt {
		panic("INSUFFICIENT_ENTITLED")
	}
	l.E, l.U = l.E-amt, Add(l.U, amt)
	l.Check()
	return l
}

// Refund moves U -> X (sponsor withdraws unallocated funds).
func (l Ledger) Refund(amt int64) Ledger {
	if amt <= 0 || l.U < amt {
		panic("INSUFFICIENT_UNALLOCATED")
	}
	l.U, l.X = l.U-amt, Add(l.X, amt)
	l.Check()
	return l
}
