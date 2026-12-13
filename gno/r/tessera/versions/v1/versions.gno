// Package versions is the compatibility registry. It EXECUTES the frozen vectors against a
// statically imported candidate and records the result with evidence type ONCHAIN_EXECUTED.
// No caller can submit a pass flag. A manifest hash is approved only if its candidate passed.
package versions

import (
	"chain/runtime"
	"strings"
	"time"

	"gno.land/p/nt/avl/v0"
	"gno.land/p/tessera/candidates/v1"
	"gno.land/p/tessera/codec/v1"
	"gno.land/p/tessera/compat/v1"
)

const (
	EvidenceOnchain = "ONCHAIN_EXECUTED"
	StateProposed   = "PROPOSED"
	StateRejected   = "REJECTED"
	StateApproved   = "APPROVED"
)

type record struct {
	manifestHash, candidateID, manifest string
	proposer                            address
	state, evidence, reason             string
	vectorHash, vectorSet               string
	executed                            int
	failures                            []compat.Failure
	evaluatedAt                         int64
}

var records avl.Tree // manifestHash -> *record

// RecordView is the public copy of a compatibility record.
type RecordView struct {
	ManifestHash, CandidateID, Manifest, State, Evidence, Reason, VectorHash, VectorSet string
	Proposer                                                                          address
	Executed                                                                          int
	Failures                                                                          []compat.Failure
	EvaluatedAt                                                                       int64
}

func get(k string) (*record, bool) {
	v := records.Get(k)
	if v == nil {
		return nil, false
	}
	return v.(*record), true
}

// candidateFor statically maps ids to imported implementations (no dynamic dispatch on data).
func candidateFor(id string) (compat.Candidate, bool) {
	switch id {
	case "bad-v2":
		return candidates.BadV2{}, true
	case "corrected-v2":
		return candidates.CorrectedV2{}, true
	}
	return nil, false
}

// ManifestHash is the canonical hash of (candidate id, bounded manifest text).
func ManifestHash(candidateID, manifest string) string {
	return codec.New("TESSERA-MANIFEST-V1").Str(candidateID).Str(manifest).Digest()
}

func direct(cur realm) address {
	prev := cur.Previous()
	if !prev.IsUserCall() {
		panic("WRONG_CALLER: direct user call required")
	}
	return prev.Address()
}

// Propose registers a candidate manifest for evaluation. The manifest is bounded descriptive text
// (e.g. "codec=v1;amount=exact-ugnot;deadline=A<S"); it grants nothing until evaluated.
func Propose(cur realm, candidateID, manifest string) string {
	who := direct(cur)
	if _, ok := candidateFor(candidateID); !ok {
		panic("INCOMPATIBLE_MANIFEST: candidate is not statically registered")
	}
	if len(manifest) == 0 || len(manifest) > 240 || strings.ContainsAny(manifest, "\n\r<>") {
		panic("BAD_FIELD: manifest")
	}
	h := ManifestHash(candidateID, manifest)
	if _, ok := get(h); ok {
		return h
	}
	records.Set(h, &record{manifestHash: h, candidateID: candidateID, manifest: manifest, proposer: who, state: StateProposed})
	return h
}

// EvaluateCandidate executes the vectors. Anyone may trigger it; the outcome is derived, never supplied.
func EvaluateCandidate(cur realm, manifestHash string) {
	r, ok := get(manifestHash)
	if !ok {
		panic("INCOMPATIBLE_MANIFEST: unknown manifest")
	}
	c, _ := candidateFor(r.candidateID)
	res := compat.Run(c)
	r.vectorHash, r.vectorSet, r.executed, r.failures = res.VectorHash, res.VectorSet, res.Executed, res.Failures
	r.evidence, r.evaluatedAt = EvidenceOnchain, time.Now().Unix()
	_ = runtime.ChainID()
	if res.Pass {
		r.state, r.reason = StateApproved, "all vectors passed"
		return
	}
	f := res.Failures[0]
	r.state = StateRejected
	r.reason = "Rejected: vector " + f.Vector + " expected " + f.Expected + " observed " + f.Observed
}

// IsApproved is true only for an exact manifest hash whose executed evaluation passed.
func IsApproved(manifestHash string) bool {
	r, ok := get(manifestHash)
	return ok && r.state == StateApproved && r.evidence == EvidenceOnchain
}

func GetRecord(manifestHash string) (RecordView, bool) {
	r, ok := get(manifestHash)
	if !ok {
		return RecordView{}, false
	}
	return RecordView{ManifestHash: r.manifestHash, CandidateID: r.candidateID, Manifest: r.manifest, State: r.state,
		Evidence: r.evidence, Reason: r.reason, VectorHash: r.vectorHash, VectorSet: r.vectorSet, Proposer: r.proposer,
		Executed: r.executed, Failures: append([]compat.Failure{}, r.failures...), EvaluatedAt: r.evaluatedAt}, true
}

func Render(path string) string {
	if path == "" {
		return "# TESSERA compatibility registry\n\nEvidence type ONCHAIN_EXECUTED means the vectors ran inside this transaction. This is not a security audit.\n"
	}
	v, ok := GetRecord(path)
	if !ok {
		return "Not found."
	}
	out := "# Candidate `" + v.CandidateID + "`\n\nState: **" + v.State + "** (" + v.Evidence + ")\n\n" + v.Reason + "\n\nVector set: " + v.VectorSet + "\n"
	for _, f := range v.Failures {
		out += "\n- `" + f.Vector + "` expected `" + f.Expected + "` observed `" + f.Observed + "`"
	}
	return out
}
