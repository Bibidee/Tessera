// Package evidence is the scoped, independent evidence registry.
//
// Each issuer namespace is controlled by its own owner address. Only the
// owner (or an operator the owner enabled) may issue or revoke credentials in
// that namespace. A credential is an issuer *attestation*, not proof of a
// unique human and not an allocation of funds. No PII is stored: subjects are
// opaque scoped IDs and reasons are neutral codes.
package evidence

import (
	"strconv"
	"strings"
	"time"

	"gno.land/p/nt/avl/v0"
	"gno.land/p/tessera/codec/v1"
)

const (
	MaxKindsPerIssuer = 8
	MaxOperators      = 8
	MaxPage           = 50

	StatusValid   = "VALID"
	StatusMissing = "MISSING"
	StatusRevoked = "REVOKED"
	StatusExpired = "EXPIRED"
	StatusNotYet  = "NOT_YET_VALID"
)

type issuer struct {
	id        string
	owner     address
	label     string
	kinds     []string
	operators []address
	active    bool
	createdAt int64
}

type credential struct {
	id         string
	issuer     string
	scope      string
	kind       string
	subject    string
	cycleRef   string // optional stable opaque external uniqueness reference
	issuedAt   int64
	validFrom  int64
	expiresAt  int64
	revoked    bool
	reason     string
	revokedAt  int64
	seq        int64
	supersedes string
}

var (
	issuers     avl.Tree // id -> *issuer
	credentials avl.Tree // credential id -> *credential
	latest      avl.Tree // issuer|scope|kind|subject -> credential id (latest revision)
	opMarkers   avl.Tree // issuer|opID -> credential id (idempotent issuance)
	issuerList  []string // registration order, bounded by pagination reads
	credSeq     int64
)

// IssuerView is the public safe subset of an issuer record.
type IssuerView struct {
	ID        string
	Owner     address
	Label     string
	Kinds     []string
	Operators []address
	Active    bool
}

// CredentialView is the public safe subset of a credential.
type CredentialView struct {
	ID, Issuer, Scope, Kind, Subject, CycleRef string
	IssuedAt, ValidFrom, ExpiresAt, RevokedAt  int64
	Revoked                                    bool
	ReasonCode                                 string
	Supersedes                                 string
}

func get(t *avl.Tree, k string) (any, bool) {
	v := t.Get(k)
	return v, v != nil
}

func nowUnix() int64 { return time.Now().Unix() }

// direct requires an EOA MsgCall (no intermediary, no MsgRun) and returns the caller.
func direct(cur realm) address {
	prev := cur.Previous()
	if !prev.IsUserCall() {
		panic("WRONG_CALLER: direct user call required")
	}
	return prev.Address()
}

func mustIssuer(id string) *issuer {
	v, ok := get(&issuers, id)
	if !ok {
		panic("NOT_AUTHORIZED: unknown issuer")
	}
	return v.(*issuer)
}

func authorized(is *issuer, who address) bool {
	if !is.active {
		return false
	}
	if is.owner == who {
		return true
	}
	for _, op := range is.operators {
		if op == who {
			return true
		}
	}
	return false
}

func containsKind(kinds []string, k string) bool {
	for _, x := range kinds {
		if x == k {
			return true
		}
	}
	return false
}

// RegisterIssuer claims a new issuer namespace for the caller. Registration alone
// confers no trust: each programme chooses which issuers it recognises.
func RegisterIssuer(cur realm, id, label, kindsCSV string) {
	owner := direct(cur)
	if !codec.IsID(id) {
		panic("BAD_FIELD: issuer id")
	}
	if len(label) == 0 || len(label) > 80 {
		panic("BAD_FIELD: label")
	}
	if issuers.Has(id) {
		panic("NOT_AUTHORIZED: namespace taken")
	}
	kinds := strings.Split(kindsCSV, ",")
	if len(kinds) == 0 || len(kinds) > MaxKindsPerIssuer {
		panic("BAD_FIELD: kinds")
	}
	for _, k := range kinds {
		if !codec.IsID(k) {
			panic("BAD_FIELD: kind")
		}
	}
	issuers.Set(id, &issuer{id: id, owner: owner, label: label, kinds: kinds, active: true, createdAt: nowUnix()})
	issuerList = append(issuerList, id)
}

// SetOperator lets only the namespace owner manage its own operators.
func SetOperator(cur realm, issuerID string, op address, enabled bool) {
	who := direct(cur)
	is := mustIssuer(issuerID)
	if is.owner != who {
		panic("NOT_AUTHORIZED: owner only")
	}
	out := []address{}
	for _, x := range is.operators {
		if x != op {
			out = append(out, x)
		}
	}
	if enabled {
		if len(out) >= MaxOperators {
			panic("BAD_FIELD: too many operators")
		}
		out = append(out, op)
	}
	is.operators = out
}

func latestKey(issuerID, scope, kind, subject string) string {
	return issuerID + "|" + scope + "|" + kind + "|" + subject
}

// Issue records an attestation. opID makes retries idempotent. validFrom 0 means immediately.
func Issue(cur realm, issuerID, scope, kind, subject, cycleRef string, validFrom, expiresAt int64, opID string) string {
	who := direct(cur)
	is := mustIssuer(issuerID)
	if !authorized(is, who) {
		panic("NOT_AUTHORIZED: not issuer owner/operator")
	}
	if !containsKind(is.kinds, kind) {
		panic("SCOPE_MISMATCH: kind not offered by issuer")
	}
	if !codec.IsID(subject) || !codec.IsID(opID) || strings.Count(scope, "|") > 0 || len(scope) == 0 || len(scope) > 130 {
		panic("BAD_FIELD: subject/op/scope")
	}
	if cycleRef != "" && !codec.IsID(cycleRef) {
		panic("BAD_FIELD: cycleRef")
	}
	now := nowUnix()
	if expiresAt <= now || expiresAt <= validFrom {
		panic("EXPIRED_CREDENTIAL: expiry must be in the future")
	}
	if validFrom < 0 {
		panic("BAD_FIELD: validFrom")
	}
	if v, ok := get(&opMarkers, issuerID + "|" + opID); ok {
		return v.(string) // idempotent retry returns the original credential
	}
	credSeq++
	id := issuerID + ".c" + strconv.FormatInt(credSeq, 10)
	key := latestKey(issuerID, scope, kind, subject)
	prev := ""
	if v, ok := get(&latest, key); ok {
		prev = v.(string)
	}
	c := &credential{id: id, issuer: issuerID, scope: scope, kind: kind, subject: subject, cycleRef: cycleRef,
		issuedAt: now, validFrom: validFrom, expiresAt: expiresAt, seq: credSeq, supersedes: prev}
	credentials.Set(id, c)
	latest.Set(key, id)
	opMarkers.Set(issuerID+"|"+opID, id)
	return id
}

// Revoke marks a credential revoked. The record is retained (append-only marker);
// a later Issue creates a *new* credential id and never revives the old one.
func Revoke(cur realm, credentialID, reasonCode string) {
	who := direct(cur)
	v, ok := get(&credentials, credentialID)
	if !ok {
		panic("MISSING_CREDENTIAL")
	}
	c := v.(*credential)
	is := mustIssuer(c.issuer)
	if !authorized(is, who) {
		panic("NOT_AUTHORIZED: not issuer owner/operator")
	}
	if !codec.IsID(reasonCode) {
		panic("BAD_FIELD: reason code")
	}
	if c.revoked {
		return
	}
	c.revoked, c.reason, c.revokedAt = true, reasonCode, nowUnix()
}

// Status evaluates the newest credential for (issuer, scope, kind, subject) at time `at`.
// Read-only; the kernel passes chain time and repeats this evaluation inside the claim tx.
func Status(issuerID, scope, kind, subject string, at int64) string {
	is, ok := get(&issuers, issuerID)
	if !ok || !is.(*issuer).active {
		return StatusMissing
	}
	idv, ok := get(&latest, latestKey(issuerID, scope, kind, subject))
	if !ok {
		return StatusMissing
	}
	cv, _ := get(&credentials, idv.(string))
	c := cv.(*credential)
	switch {
	case c.revoked:
		return StatusRevoked
	case at >= c.expiresAt:
		return StatusExpired
	case at < c.validFrom:
		return StatusNotYet
	}
	return StatusValid
}

// CycleRef returns the opaque external uniqueness reference of the newest credential ("" if none).
func CycleRef(issuerID, scope, kind, subject string) string {
	idv, ok := get(&latest, latestKey(issuerID, scope, kind, subject))
	if !ok {
		return ""
	}
	cv, _ := get(&credentials, idv.(string))
	return cv.(*credential).cycleRef
}

// IssuerExists reports whether an issuer namespace is registered and active.
func IssuerExists(id string) bool {
	v, ok := get(&issuers, id)
	return ok && v.(*issuer).active
}

// KindOffered reports whether an issuer offers a credential kind.
func KindOffered(issuerID, kind string) bool {
	v, ok := get(&issuers, issuerID)
	return ok && containsKind(v.(*issuer).kinds, kind)
}

// GetIssuer returns a copy of the public issuer view.
func GetIssuer(id string) (IssuerView, bool) {
	v, ok := get(&issuers, id)
	if !ok {
		return IssuerView{}, false
	}
	is := v.(*issuer)
	return IssuerView{ID: is.id, Owner: is.owner, Label: is.label, Kinds: append([]string{}, is.kinds...),
		Operators: append([]address{}, is.operators...), Active: is.active}, true
}

// GetCredential returns a copy of a credential view.
func GetCredential(id string) (CredentialView, bool) {
	v, ok := get(&credentials, id)
	if !ok {
		return CredentialView{}, false
	}
	c := v.(*credential)
	return CredentialView{ID: c.id, Issuer: c.issuer, Scope: c.scope, Kind: c.kind, Subject: c.subject, CycleRef: c.cycleRef,
		IssuedAt: c.issuedAt, ValidFrom: c.validFrom, ExpiresAt: c.expiresAt, RevokedAt: c.revokedAt, Revoked: c.revoked,
		ReasonCode: c.reason, Supersedes: c.supersedes}, true
}

// IssuerCount is the number of registered issuers.
func IssuerCount() int { return len(issuerList) }

// ListIssuers returns up to MaxPage issuer ids starting at offset.
func ListIssuers(offset, limit int) []string {
	if limit > MaxPage || limit < 0 {
		limit = MaxPage
	}
	if offset < 0 || offset >= len(issuerList) {
		return []string{}
	}
	end := offset + limit
	if end > len(issuerList) {
		end = len(issuerList)
	}
	return append([]string{}, issuerList[offset:end]...)
}

// Render is a bounded, injection-safe public view.
func Render(path string) string {
	if path == "" {
		out := "# TESSERA evidence registry\n\nRead-only public view. An issuer attestation is not proof of a unique human.\n\n"
		out += "Registered issuers: " + strconv.Itoa(len(issuerList)) + "\n\n"
		for _, id := range ListIssuers(0, 20) {
			is, _ := GetIssuer(id)
			out += "- `" + id + "` — " + escape(is.Label) + "\n"
		}
		return out
	}
	if strings.HasPrefix(path, "issuer/") {
		is, ok := GetIssuer(strings.TrimPrefix(path, "issuer/"))
		if !ok {
			return "Issuer not found."
		}
		return "# Issuer `" + is.ID + "`\n\nLabel: " + escape(is.Label) + "\n\nKinds: " + strings.Join(is.Kinds, ", ") + "\n"
	}
	return "Not found."
}

func escape(s string) string {
	r := strings.NewReplacer("<", "&lt;", ">", "&gt;", "[", "\\[", "]", "\\]", "`", "'", "|", "/", "\n", " ", "\r", " ", "*", "\\*", "_", "\\_")
	return r.Replace(s)
}
