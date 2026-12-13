// Package compat is a bounded, deterministic comparator for programme-version candidates.
//
// A Candidate declares how it interprets an OUTSTANDING (already vested/reserved) voucher.
// The comparator executes the frozen golden vectors against it and reports expected vs
// observed values. It is not arbitrary code execution: candidates are statically imported
// pure implementations, and passing says nothing about arbitrary client source.
package compat

import (
	"strconv"

	"gno.land/p/tessera/codec/v1"
)

// Candidate is the pure interface a version candidate implements.
type Candidate interface {
	Name() string
	// Amount returns how the candidate interprets a frozen reimbursement in ugnot.
	Amount(frozenUgnot int64) int64
	// Cutoffs returns the (acceptBy, settleBy) the candidate derives from frozen deadlines.
	Cutoffs(acceptBy, settleBy int64) (int64, int64)
	// VoucherDomain returns the voucher commitment domain the candidate uses.
	VoucherDomain() string
	// Settles reports whether the candidate would allow settlement at `now` for settleBy.
	Settles(now, settleBy int64) bool
}

// Failure records one mismatching vector.
type Failure struct {
	Vector, Expected, Observed string
}

// Result is the outcome of running the vector set.
type Result struct {
	Pass        bool
	VectorSet   string
	VectorHash  string
	Failures    []Failure
	Executed    int
}

const VectorSet = "tessera-compat-vectors/1"

type vec struct{ name, expected, observed string }

func i(n int64) string { return strconv.FormatInt(n, 10) }

func b(v bool) string { return strconv.FormatBool(v) }

// vectors executes every golden vector against c.
func vectors(c Candidate) []vec {
	out := []vec{}
	for _, a := range []int64{2_500_000, 1, 1_000_000, 9_999_999} {
		out = append(out, vec{"amount:" + i(a), i(a), i(c.Amount(a))})
	}
	ab, sb := c.Cutoffs(1_086_400, 1_172_800)
	out = append(out, vec{"cutoff.accept", "1086400", i(ab)}, vec{"cutoff.settle", "1172800", i(sb)})
	out = append(out, vec{"voucher.domain", codec.DomainVouch, c.VoucherDomain()})
	// A<S boundary semantics: settle allowed strictly before S, rejected at S.
	out = append(out, vec{"settle.before", "true", b(c.Settles(1_172_799, 1_172_800))})
	out = append(out, vec{"settle.at-S", "false", b(c.Settles(1_172_800, 1_172_800))})
	return out
}

// VectorHash identifies the exact vector set (names + expected values).
func VectorHash() string {
	w := codec.New("TESSERA-VECTORS-V1").Str(VectorSet)
	for _, v := range vectors(reference{}) {
		w.Str(v.name).Str(v.expected)
	}
	return w.Digest()
}

// Run evaluates a candidate against the frozen vectors.
func Run(c Candidate) Result {
	res := Result{VectorSet: VectorSet, VectorHash: VectorHash(), Pass: true}
	for _, v := range vectors(c) {
		res.Executed++
		if v.expected != v.observed {
			res.Pass = false
			res.Failures = append(res.Failures, Failure{Vector: v.name, Expected: v.expected, Observed: v.observed})
		}
	}
	return res
}

// reference is used only to derive the expected values' hash.
type reference struct{}

func (reference) Name() string                         { return "reference" }
func (reference) Amount(a int64) int64                 { return a }
func (reference) Cutoffs(a, s int64) (int64, int64)    { return a, s }
func (reference) VoucherDomain() string                { return codec.DomainVouch }
func (reference) Settles(now, settleBy int64) bool     { return now < settleBy }
