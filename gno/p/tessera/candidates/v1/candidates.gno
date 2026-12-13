// Package candidates holds deterministic, statically imported demo candidates for the
// compatibility harness. BadV2 is deliberately incompatible and exists only to be REJECTED.
package candidates

import "gno.land/p/tessera/codec/v1"

// BadV2 truncates a reimbursement to whole GNOT (2.5 GNOT is read as 2 GNOT) and shifts a
// cutoff by one second. It must fail the frozen vectors.
type BadV2 struct{}

func (BadV2) Name() string { return "bad-v2" }
func (BadV2) Amount(a int64) int64 { return a / 1_000_000 * 1_000_000 }
func (BadV2) Cutoffs(a, s int64) (int64, int64) { return a, s + 1 }
func (BadV2) VoucherDomain() string { return codec.DomainVouch }
func (BadV2) Settles(now, settleBy int64) bool { return now <= settleBy }

// CorrectedV2 changes presentation only and keeps every outstanding-voucher semantic.
type CorrectedV2 struct{}

func (CorrectedV2) Name() string { return "corrected-v2" }
func (CorrectedV2) Amount(a int64) int64 { return a }
func (CorrectedV2) Cutoffs(a, s int64) (int64, int64) { return a, s }
func (CorrectedV2) VoucherDomain() string { return codec.DomainVouch }
func (CorrectedV2) Settles(now, settleBy int64) bool { return now < settleBy }
