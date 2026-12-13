// Package kernel is the immutable TESSERA entitlement kernel: the authoritative
// liability ledger, rule evaluator and settlement engine.
//
// One lifecycle: fund -> claim (vested entitlements) -> reserve (provider-bound)
// -> redeem (exactly-once payout) / release / refund of unallocated funds only.
// There is no admin sweep, no discretionary clawback and no pause of valid
// redemption. All amounts are integer ugnot.
package kernel

import (
	"chain"
	"chain/banker"
	"chain/runtime"
	"chain/runtime/unsafe"
	"crypto/ed25519"
	"strconv"
	"strings"
	"time"

	"gno.land/p/nt/avl/v0"
	"gno.land/p/tessera/accounting/v1"
	"gno.land/p/tessera/codec/v1"
	"gno.land/r/tessera/evidence/v1"
	"gno.land/r/tessera/versions/v1"
)

const (
	Denom          = "ugnot"
	MaxUnitsClaim  = 20
	MaxProviders   = 8
	MaxGroups      = 4
	MaxLeaves      = 16
	MaxIntentTTL   = 7 * 24 * 3600
	MaxPage        = 50
	StatusAvail    = "AVAILABLE"
	StatusReserved = "RESERVED"
	StatusSettled  = "SETTLED"
	StatusExpired  = "EXPIRED"
	StatusReleased = "RELEASED"
)

type programme struct {
	id, title, service, summary string
	sponsor                     address
	activeVersion               string
	versions                    []string
	paused, closed              bool
	ledger                      accounting.Ledger
	unitSeq                     int64
	createdAt                   int64
}

type version struct {
	programme, id                   string
	reimb, unitsPerClaim            int64
	cycle                           string
	claimStart, claimEnd, entExpiry int64
	acceptWindow, settleGrace       int64
	providers                       []string
	providersCSV, policy            string
	groups                          [][]leaf
	digest                          string
	manifest                        string
}

type leaf struct{ issuer, kind string }

type provider struct {
	id, label           string
	controller, payout  address
	accepting           bool
}

type terminal struct {
	pub        []byte
	keyVersion int64
	active     bool
}

type entitlement struct {
	id, programme, version, subject string
	amount, expiry                  int64
	status, resID                   string
}

type reservation struct {
	id, entitlement, programme, version, subject string
	amount                                       int64
	provider, terminalID                         string
	controller, payout                           address
	termPub                                      []byte
	keyVersion                                   int64
	commitment                                   string
	acceptBy, settleBy, createdAt                int64
	status                                       string
	settledAt                                    int64
}

var (
	programmes   avl.Tree // id -> *programme
	vers         avl.Tree // prog|ver -> *version
	providers    avl.Tree // id -> *provider
	terminals    avl.Tree // provider|terminal -> *terminal
	entitlements avl.Tree // id -> *entitlement
	reservations avl.Tree // id -> *reservation
	subjects     avl.Tree // subject -> pubkey bytes
	claims       avl.Tree // prog|cycle|subject -> units csv
	refMarkers   avl.Tree // prog|cycle|issuer|ref -> subject
	ops          avl.Tree // subject|nonce -> digest|result
	progList     []string
	resIndex     avl.Tree // provider|%012d -> reservation id (paged terminal sync)
	provResSeq   map[string]int64
	totalLiab    int64
)

// ---------- helpers ----------

func now() int64 { return time.Now().Unix() }

func get(t *avl.Tree, k string) (any, bool) {
	v := t.Get(k)
	return v, v != nil
}

func fail(code, msg string) { panic(code + ": " + msg) }

// direct enforces an EOA MsgCall: the immediate caller must be a user realm, so
// neither an intermediary contract nor MsgRun can act for the user.
func direct(cur realm) address {
	prev := cur.Previous()
	if !prev.IsUserCall() {
		fail("WRONG_CALLER", "direct user call required")
	}
	return prev.Address()
}

func mustProg(id string) *programme {
	v, ok := get(&programmes, id)
	if !ok {
		fail("NOT_AUTHORIZED", "unknown programme")
	}
	return v.(*programme)
}

func mustVersion(prog, ver string) *version {
	v, ok := get(&vers, prog+"|"+ver)
	if !ok {
		fail("INCOMPATIBLE_MANIFEST", "unknown version")
	}
	return v.(*version)
}

func mustEnt(id string) *entitlement {
	v, ok := get(&entitlements, id)
	if !ok {
		fail("UNIT_NOT_AVAILABLE", "unknown entitlement")
	}
	return v.(*entitlement)
}

func mustRes(id string) *reservation {
	v, ok := get(&reservations, id)
	if !ok {
		fail("INVALID_COMMITMENT", "unknown reservation")
	}
	return v.(*reservation)
}

func contains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

// checkSolvency asserts the realm's bank balance covers all programme liabilities U+E+R.
func checkSolvency(cur realm) {
	bal := banker.NewReadonlyBanker().GetCoin(cur.Address(), Denom)
	if bal < totalLiab {
		fail("DEPOSIT_REQUIRED", "bank balance below liabilities")
	}
}

func send(cur realm, to address, amt int64) {
	banker.NewBanker(banker.BankerTypeRealmSend, cur).SendCoins(cur.Address(), to, chain.Coins{{Denom, amt}})
}

// ---------- programme creation ----------

// Config is the bounded set of immutable terms of a programme version. It is internal: public
// entrypoints take primitives so they are callable from gnokey and from other realms.
type Config struct {
	Reimb, UnitsPerClaim                       int64
	Cycle                                      string
	ClaimStart, ClaimEnd, EntExpiry            int64
	AcceptWindow, SettleGrace                  int64
	ProvidersCSV, Policy                       string
}

func parsePolicy(policy string) [][]leaf {
	groups := [][]leaf{}
	total := 0
	for _, g := range strings.Split(policy, ";") {
		leaves := []leaf{}
		for _, l := range strings.Split(g, "+") {
			parts := strings.Split(l, ":")
			if len(parts) != 2 || !codec.IsID(parts[0]) || !codec.IsID(parts[1]) {
				fail("BAD_FIELD", "policy leaf must be issuer:kind")
			}
			if !evidence.IssuerExists(parts[0]) || !evidence.KindOffered(parts[0], parts[1]) {
				fail("SCOPE_MISMATCH", "unknown issuer or kind in policy")
			}
			for _, e := range leaves {
				if e.issuer == parts[0] && e.kind == parts[1] {
					fail("BAD_FIELD", "duplicate leaf in group")
				}
			}
			leaves = append(leaves, leaf{parts[0], parts[1]})
			total++
		}
		groups = append(groups, leaves)
	}
	if len(groups) == 0 || len(groups) > MaxGroups || total > MaxLeaves {
		fail("BAD_FIELD", "policy bounds")
	}
	return groups
}

func buildVersion(prog, vid string, c Config, manifest string) *version {
	if !codec.IsID(vid) || !codec.IsID(c.Cycle) {
		fail("BAD_FIELD", "ids")
	}
	if c.Reimb <= 0 || c.UnitsPerClaim <= 0 || c.UnitsPerClaim > MaxUnitsClaim {
		fail("BAD_AMOUNT", "reimbursement/units")
	}
	accounting.Mul(c.Reimb, c.UnitsPerClaim) // overflow check
	n := now()
	if !(c.ClaimStart < c.ClaimEnd) || c.ClaimEnd <= n || c.EntExpiry <= c.ClaimStart {
		fail("BAD_FIELD", "claim window")
	}
	if c.AcceptWindow <= 0 || c.SettleGrace <= 0 || c.AcceptWindow > 90*86400 || c.SettleGrace > 90*86400 {
		fail("BAD_FIELD", "offline windows")
	}
	pids := strings.Split(c.ProvidersCSV, ",")
	if len(pids) == 0 || len(pids) > MaxProviders {
		fail("BAD_FIELD", "providers")
	}
	for i, pid := range pids {
		if _, ok := get(&providers, pid); !ok {
			fail("PROVIDER_NOT_ALLOWED", "provider not registered: "+pid)
		}
		for _, q := range pids[:i] {
			if q == pid {
				fail("BAD_FIELD", "duplicate provider")
			}
		}
	}
	groups := parsePolicy(c.Policy)
	d := codec.TermsDigest(prog, vid, c.Reimb, c.UnitsPerClaim, c.Cycle, c.ClaimStart, c.ClaimEnd, c.EntExpiry,
		c.AcceptWindow, c.SettleGrace, c.ProvidersCSV, c.Policy)
	return &version{programme: prog, id: vid, reimb: c.Reimb, unitsPerClaim: c.UnitsPerClaim, cycle: c.Cycle,
		claimStart: c.ClaimStart, claimEnd: c.ClaimEnd, entExpiry: c.EntExpiry, acceptWindow: c.AcceptWindow,
		settleGrace: c.SettleGrace, providers: pids, providersCSV: c.ProvidersCSV, policy: c.Policy,
		groups: groups, digest: d, manifest: manifest}
}

// CreateProgramme publishes version v1. It moves no funds; fund separately with Fund.
func CreateProgramme(cur realm, id, title, service, summary string, reimb, unitsPerClaim int64, cycle string,
	claimStart, claimEnd, entExpiry, acceptWindow, settleGrace int64, providersCSV, policy string) {
	c := Config{Reimb: reimb, UnitsPerClaim: unitsPerClaim, Cycle: cycle, ClaimStart: claimStart, ClaimEnd: claimEnd,
		EntExpiry: entExpiry, AcceptWindow: acceptWindow, SettleGrace: settleGrace, ProvidersCSV: providersCSV, Policy: policy}
	sponsor := direct(cur)
	if !codec.IsID(id) {
		fail("BAD_FIELD", "programme id")
	}
	if len(title) == 0 || len(title) > 80 || len(service) == 0 || len(service) > 48 || len(summary) > 240 {
		fail("BAD_FIELD", "text bounds")
	}
	if programmes.Has(id) {
		fail("NOT_AUTHORIZED", "programme id taken")
	}
	v := buildVersion(id, "v1", c, "")
	programmes.Set(id, &programme{id: id, title: title, service: service, summary: summary, sponsor: sponsor,
		activeVersion: "v1", versions: []string{"v1"}, createdAt: now()})
	vers.Set(id+"|v1", v)
	progList = append(progList, id)
}

// ActivateVersion publishes a NEW immutable version for FUTURE issuance only. It requires the
// sponsor and an exact manifest hash whose candidate passed the executed compatibility vectors.
// Existing entitlements, reservations, amounts, windows and provider allowlists are untouched.
func ActivateVersion(cur realm, id, versionID, manifestHash string, reimb, unitsPerClaim int64, cycle string,
	claimStart, claimEnd, entExpiry, acceptWindow, settleGrace int64, providersCSV, policy string) {
	c := Config{Reimb: reimb, UnitsPerClaim: unitsPerClaim, Cycle: cycle, ClaimStart: claimStart, ClaimEnd: claimEnd,
		EntExpiry: entExpiry, AcceptWindow: acceptWindow, SettleGrace: settleGrace, ProvidersCSV: providersCSV, Policy: policy}
	p := mustProg(id)
	if direct(cur) != p.sponsor {
		fail("NOT_AUTHORIZED", "sponsor only")
	}
	if !versions.IsApproved(manifestHash) {
		fail("INCOMPATIBLE_MANIFEST", "manifest is not an approved, executed-and-passed candidate")
	}
	if vers.Has(id + "|" + versionID) {
		fail("BAD_FIELD", "version id exists")
	}
	if len(p.versions) >= 16 {
		fail("BAD_FIELD", "too many versions")
	}
	v := buildVersion(id, versionID, c, manifestHash)
	vers.Set(id+"|"+versionID, v)
	p.versions = append(p.versions, versionID)
	p.activeVersion = versionID
}

// SetIssuancePaused pauses/resumes NEW issuance only. Vested rights and reservations are unaffected.
func SetIssuancePaused(cur realm, id string, paused bool) {
	p := mustProg(id)
	if direct(cur) != p.sponsor {
		fail("NOT_AUTHORIZED", "sponsor only")
	}
	p.paused = paused
}

// CloseIssuance permanently stops new claims. Existing rights and reservations remain valid.
func CloseIssuance(cur realm, id string) {
	p := mustProg(id)
	if direct(cur) != p.sponsor {
		fail("NOT_AUTHORIZED", "sponsor only")
	}
	p.closed = true
}

// ---------- funding ----------

// Fund credits the actual coins attached to this direct call to the programme's
// unallocated balance U. Only the programme sponsor may fund. Exactly one coin of
// denom ugnot is accepted; anything else aborts the transaction.
func Fund(cur realm, id string) {
	who := direct(cur)
	p := mustProg(id)
	if who != p.sponsor {
		fail("NOT_AUTHORIZED", "sponsor only")
	}
	sent := unsafe.OriginSend()
	if len(sent) != 1 || sent[0].Denom != Denom || sent[0].Amount <= 0 {
		fail("BAD_AMOUNT", "attach exactly one positive ugnot coin")
	}
	d := sent[0].Amount
	p.ledger = p.ledger.Fund(d)
	totalLiab = accounting.Add(totalLiab, d)
	checkSolvency(cur)
}

// RefundUnallocated returns only U (never reserved or vested amounts) to the original sponsor.
func RefundUnallocated(cur realm, id string, amount int64) {
	p := mustProg(id)
	if direct(cur) != p.sponsor {
		fail("NOT_AUTHORIZED", "sponsor only")
	}
	nl := p.ledger.Refund(amount)
	p.ledger = nl
	totalLiab = accounting.Sub(totalLiab, amount)
	send(cur, p.sponsor, amount)
	checkSolvency(cur)
}

// ---------- providers and terminals ----------

func RegisterProvider(cur realm, id, label string, payout address) {
	who := direct(cur)
	if !codec.IsID(id) || len(label) == 0 || len(label) > 80 || !payout.IsValid() {
		fail("BAD_FIELD", "provider")
	}
	if providers.Has(id) {
		fail("NOT_AUTHORIZED", "provider id taken")
	}
	providers.Set(id, &provider{id: id, label: label, controller: who, payout: payout, accepting: true})
}

func mustProvider(id string) *provider {
	v, ok := get(&providers, id)
	if !ok {
		fail("PROVIDER_NOT_ALLOWED", "unknown provider")
	}
	return v.(*provider)
}

// SetAccepting lets a provider voluntarily stop/resume NEW reservations. It never affects
// outstanding reservations, which stay settleable.
func SetAccepting(cur realm, providerID string, accepting bool) {
	pr := mustProvider(providerID)
	if direct(cur) != pr.controller {
		fail("NOT_AUTHORIZED", "provider controller only")
	}
	pr.accepting = accepting
}

// RegisterTerminal registers or rotates a terminal key with proof of possession.
// Rotation increments keyVersion; reservations keep the key snapshot they were created with.
func RegisterTerminal(cur realm, providerID, terminalID, pubHex, popSigHex string) {
	who := direct(cur)
	pr := mustProvider(providerID)
	if who != pr.controller {
		fail("NOT_AUTHORIZED", "provider controller only")
	}
	if !codec.IsID(terminalID) {
		fail("BAD_FIELD", "terminal id")
	}
	pub := codec.DecodeHex(pubHex, 32)
	sig := codec.DecodeHex(popSigHex, 64)
	key := providerID + "|" + terminalID
	kv := int64(1)
	if t, ok := get(&terminals, key); ok {
		kv = t.(*terminal).keyVersion + 1
	}
	msg := codec.EncodeTerminalPoP(runtime.ChainID(), cur.PkgPath(), providerID, terminalID, kv, pub)
	if !ed25519.Verify(pub, msg, sig) {
		fail("BAD_SIGNATURE", "terminal proof of possession")
	}
	terminals.Set(key, &terminal{pub: pub, keyVersion: kv, active: true})
}

// ---------- claim ----------

func verifyBeneficiary(pub, msg []byte, sigHex string) {
	if !ed25519.Verify(pub, msg, codec.DecodeHex(sigHex, 64)) {
		fail("BAD_SIGNATURE", "beneficiary signature")
	}
}

func checkIntentTime(expiresAt int64) {
	n := now()
	if expiresAt <= n {
		fail("EXPIRED_INTENT", "intent expired")
	}
	if expiresAt > n+MaxIntentTTL {
		fail("EXPIRED_INTENT", "intent ttl too long")
	}
}

// evaluate returns "" when the policy is satisfied, otherwise the reason code of the first group's first gap.
func evaluate(v *version, subject string, at int64) (string, []leaf) {
	scope := v.programme + "/" + v.cycle
	firstReason := ""
	for gi, g := range v.groups {
		okAll := true
		for _, l := range g {
			st := evidence.Status(l.issuer, scope, l.kind, subject, at)
			if st != evidence.StatusValid {
				okAll = false
				if gi == 0 && firstReason == "" {
					switch st {
					case evidence.StatusRevoked:
						firstReason = "REVOKED_CREDENTIAL"
					case evidence.StatusExpired:
						firstReason = "EXPIRED_CREDENTIAL"
					default:
						firstReason = "MISSING_CREDENTIAL"
					}
				}
			}
		}
		if okAll {
			return "", g
		}
	}
	if firstReason == "" {
		firstReason = "MISSING_CREDENTIAL"
	}
	return firstReason, nil
}

// EligibilityPreview is a read-only, possibly stale check. Claim repeats it authoritatively.
func EligibilityPreview(programmeID, subject string) string {
	p := mustProg(programmeID)
	v := mustVersion(programmeID, p.activeVersion)
	r, _ := evaluate(v, subject, now())
	if r == "" {
		return "ELIGIBLE"
	}
	return r
}

// Claim vests UnitsPerClaim entitlements for the beneficiary identified by pubkey. The caller is
// only a relay: it pays gas/storage and cannot alter any signed field or sign for the beneficiary.
// Returns the unit ids (comma separated); an identical retry returns the original ids.
func Claim(cur realm, programmeID, versionID, pubHex, nonceHex string, expiresAt int64, sigHex string) string {
	p := mustProg(programmeID)
	v := mustVersion(programmeID, versionID)
	if versionID != p.activeVersion {
		fail("INCOMPATIBLE_MANIFEST", "not the active version")
	}
	pub := codec.DecodeHex(pubHex, 32)
	nonce := codec.DecodeHex(nonceHex, len(nonceHex)/2)
	subject := codec.SubjectID(pub)
	msg := codec.EncodeClaim(codec.ClaimAuth{ChainID: runtime.ChainID(), KernelPath: cur.PkgPath(),
		ProgrammeID: programmeID, VersionID: versionID, CycleID: v.cycle, Subject: subject,
		Pubkey: pub, TermsDigest: codec.DecodeHex(v.digest, 32), Nonce: nonce, ExpiresAt: expiresAt})
	verifyBeneficiary(pub, msg, sigHex)
	digest := codec.Sha256Hex(msg)

	// idempotent retry / conflict detection happens before the expiry check so a confirmed
	// claim can always be reconciled after the intent lapses.
	opKey := subject + "|" + nonceHex
	if o, ok := get(&ops, opKey); ok {
		parts := strings.SplitN(o.(string), "|", 2)
		if parts[0] == digest {
			return parts[1]
		}
		fail("NONCE_CONFLICT", "nonce used by a different intent")
	}
	checkIntentTime(expiresAt)
	n := now()
	if p.closed || p.paused {
		fail("ISSUANCE_PAUSED", "programme is not issuing")
	}
	if n < v.claimStart || n >= v.claimEnd {
		fail("ISSUANCE_PAUSED", "outside claim window")
	}
	claimKey := programmeID + "|" + v.cycle + "|" + subject
	if claims.Has(claimKey) {
		fail("CLAIM_ALREADY_USED", "subject already claimed this cycle")
	}
	reason, group := evaluate(v, subject, n)
	if reason != "" {
		fail(reason, "eligibility not satisfied")
	}
	scope := programmeID + "/" + v.cycle
	for _, l := range group {
		if ref := evidence.CycleRef(l.issuer, scope, l.kind, subject); ref != "" {
			rk := programmeID + "|" + v.cycle + "|" + l.issuer + "|" + ref
			if o, ok := get(&refMarkers, rk); ok && o.(string) != subject {
				fail("CLAIM_ALREADY_USED", "issuer uniqueness reference already used")
			}
		}
	}
	amount := accounting.Mul(v.unitsPerClaim, v.reimb)
	nl := p.ledger.Allocate(amount) // aborts INSUFFICIENT_UNALLOCATED

	ids := make([]string, 0, int(v.unitsPerClaim))
	for i := int64(0); i < v.unitsPerClaim; i++ {
		p.unitSeq = accounting.Add(p.unitSeq, 1)
		id := programmeID + ".u" + strconv.FormatInt(p.unitSeq, 10)
		entitlements.Set(id, &entitlement{id: id, programme: programmeID, version: versionID, subject: subject,
			amount: v.reimb, expiry: v.entExpiry, status: StatusAvail})
		ids = append(ids, id)
	}
	for _, l := range group {
		if ref := evidence.CycleRef(l.issuer, scope, l.kind, subject); ref != "" {
			refMarkers.Set(programmeID+"|"+v.cycle+"|"+l.issuer+"|"+ref, subject)
		}
	}
	p.ledger = nl
	csv := strings.Join(ids, ",")
	subjects.Set(subject, pub)
	claims.Set(claimKey, csv)
	ops.Set(opKey, digest+"|"+csv)
	return csv
}

// ---------- reserve ----------

func reservationID(entID, commitment string) string {
	return "r-" + codec.Sha256Hex([]byte(entID + "|" + commitment))[:24]
}

// ReserveID is the deterministic reservation id for (entitlement, commitment); clients compute it before submitting.
func ReserveID(entitlementID, commitmentHex string) string { return reservationID(entitlementID, commitmentHex) }

// Reserve binds an AVAILABLE entitlement to one provider and terminal (E -> R). Only the
// beneficiary's signature authorises it; the relay pays fees. The bearer secret is never submitted.
func Reserve(cur realm, entitlementID, providerID, terminalID, commitmentHex, nonceHex string,
	keyVersion, acceptBy, settleBy, expiresAt int64, sigHex string) string {
	e := mustEnt(entitlementID)
	p := mustProg(e.programme)
	v := mustVersion(e.programme, e.version)
	pubv, ok := get(&subjects, e.subject)
	if !ok {
		fail("NOT_AUTHORIZED", "unknown subject")
	}
	pub := pubv.([]byte)
	commitment := codec.DecodeHex(commitmentHex, 32)
	nonce := codec.DecodeHex(nonceHex, len(nonceHex)/2)
	msg := codec.EncodeReserve(codec.ReserveAuth{ChainID: runtime.ChainID(), KernelPath: cur.PkgPath(),
		EntitlementID: entitlementID, OriginalVersion: e.version, Subject: e.subject, ProviderID: providerID,
		TerminalID: terminalID, TerminalKeyVersion: keyVersion, Amount: e.amount, AcceptBy: acceptBy, SettleBy: settleBy,
		Commitment: commitment, TermsDigest: codec.DecodeHex(v.digest, 32), Nonce: nonce, ExpiresAt: expiresAt})
	verifyBeneficiary(pub, msg, sigHex)
	digest := codec.Sha256Hex(msg)
	rid := reservationID(entitlementID, commitmentHex)

	opKey := e.subject + "|" + nonceHex
	if o, ok := get(&ops, opKey); ok {
		parts := strings.SplitN(o.(string), "|", 2)
		if parts[0] == digest {
			return parts[1]
		}
		fail("NONCE_CONFLICT", "nonce used by a different intent")
	}
	checkIntentTime(expiresAt)
	n := now()
	if e.status != StatusAvail {
		fail("UNIT_NOT_AVAILABLE", "entitlement is "+e.status)
	}
	if n >= e.expiry {
		fail("UNIT_NOT_AVAILABLE", "entitlement expired")
	}
	if !contains(v.providers, providerID) {
		fail("PROVIDER_NOT_ALLOWED", "not in the original provider allowlist")
	}
	pr := mustProvider(providerID)
	if !pr.accepting {
		fail("PROVIDER_NOT_ALLOWED", "provider is not accepting new reservations")
	}
	tv, ok := get(&terminals, providerID+"|"+terminalID)
	if !ok {
		fail("TERMINAL_MISMATCH", "unknown terminal")
	}
	t := tv.(*terminal)
	if !t.active || t.keyVersion != keyVersion {
		fail("TERMINAL_MISMATCH", "terminal inactive or key version differs")
	}
	if !(n < acceptBy && acceptBy < settleBy) || acceptBy > n+v.acceptWindow || settleBy > acceptBy+v.settleGrace || acceptBy > e.expiry {
		fail("BAD_FIELD", "acceptance/settlement deadlines out of bounds")
	}
	if reservations.Has(rid) {
		fail("INVALID_COMMITMENT", "commitment already used")
	}
	p.ledger = p.ledger.Reserve(e.amount)
	reservations.Set(rid, &reservation{id: rid, entitlement: entitlementID, programme: e.programme, version: e.version,
		subject: e.subject, amount: e.amount, provider: providerID, terminalID: terminalID, controller: pr.controller,
		payout: pr.payout, termPub: append([]byte{}, t.pub...), keyVersion: t.keyVersion, commitment: commitmentHex,
		acceptBy: acceptBy, settleBy: settleBy, createdAt: n, status: StatusReserved})
	if provResSeq == nil {
		provResSeq = map[string]int64{}
	}
	provResSeq[providerID]++
	resIndex.Set(providerID+"|"+pad12(provResSeq[providerID]), rid)
	e.status, e.resID = StatusReserved, rid
	ops.Set(opKey, digest+"|"+rid)
	return rid
}

// ---------- redeem / release / expire ----------

// Redeem settles a reservation exactly once. Only the reservation's frozen provider controller
// may call, directly, with the bearer secret and a valid terminal-signed acceptance receipt.
func Redeem(cur realm, resID, ref, secretHex string, acceptedLocal int64, acceptNonceHex, sigHex string) {
	who := direct(cur)
	r := mustRes(resID)
	if r.status == StatusSettled {
		fail("RESERVATION_ALREADY_SETTLED", "already settled")
	}
	if r.status != StatusReserved {
		fail("INVALID_COMMITMENT", "reservation is "+r.status)
	}
	if who != r.controller {
		fail("WRONG_CALLER", "only the frozen provider controller may redeem")
	}
	n := now()
	if n >= r.settleBy {
		fail("SETTLEMENT_WINDOW_CLOSED", "settlement deadline passed")
	}
	secret := codec.DecodeHex(secretHex, 32)
	if codec.VoucherCommit(runtime.ChainID(), cur.PkgPath(), r.programme, r.entitlement, r.provider, r.terminalID, ref, secret) != r.commitment {
		fail("INVALID_COMMITMENT", "secret does not match commitment")
	}
	msg := codec.EncodeAccept(runtime.ChainID(), cur.PkgPath(), r.id, codec.DecodeHex(r.commitment, 32), r.terminalID,
		r.keyVersion, r.provider, r.amount, r.acceptBy, r.settleBy, acceptedLocal, codec.DecodeHex(acceptNonceHex, len(acceptNonceHex)/2))
	if !ed25519.Verify(r.termPub, msg, codec.DecodeHex(sigHex, 64)) {
		fail("BAD_SIGNATURE", "terminal receipt")
	}
	p := mustProg(r.programme)
	nl := p.ledger.Settle(r.amount)
	// state first, payout last; any panic reverts both
	p.ledger = nl
	r.status, r.settledAt = StatusSettled, n
	mustEnt(r.entitlement).status = StatusSettled
	totalLiab = accounting.Sub(totalLiab, r.amount)
	send(cur, r.payout, r.amount)
	checkSolvency(cur)
}

// ReleaseExpiredReservation is permissionless once chain time >= S. R returns to E when the
// entitlement is still valid, otherwise to U. The old reservation is dead forever.
func ReleaseExpiredReservation(cur realm, resID string) {
	r := mustRes(resID)
	if r.status != StatusReserved {
		fail("INVALID_COMMITMENT", "reservation is "+r.status)
	}
	n := now()
	if n < r.settleBy {
		fail("RESERVATION_STILL_LOCKED", "settlement window still open")
	}
	p := mustProg(r.programme)
	e := mustEnt(r.entitlement)
	if n < e.expiry {
		p.ledger = p.ledger.ReleaseToE(r.amount)
		e.status = StatusAvail
	} else {
		p.ledger = p.ledger.ReleaseToU(r.amount)
		e.status = StatusExpired
	}
	e.resID = ""
	r.status = StatusReleased
}

// ExpireEntitlement returns an unreserved, expired entitlement to U. RESERVED units cannot expire.
func ExpireEntitlement(cur realm, entID string) {
	e := mustEnt(entID)
	if e.status != StatusAvail {
		fail("UNIT_NOT_AVAILABLE", "only AVAILABLE units expire")
	}
	if now() < e.expiry {
		fail("RESERVATION_STILL_LOCKED", "not yet expired")
	}
	p := mustProg(e.programme)
	p.ledger = p.ledger.ExpireToU(e.amount)
	e.status = StatusExpired
}

// ---------- public views (copies only) ----------

type ProgrammeView struct {
	ID, Title, Service, Summary, ActiveVersion string
	Sponsor                                    address
	Paused, Closed                             bool
	F, U, E, R, P, X                           int64
}

type VersionView struct {
	Programme, ID, Cycle, ProvidersCSV, Policy, TermsDigest string
	Reimb, UnitsPerClaim, ClaimStart, ClaimEnd, EntExpiry   int64
	AcceptWindow, SettleGrace                               int64
}

type EntitlementView struct {
	ID, Programme, Version, Subject, Status, ReservationID string
	Amount, Expiry                                        int64
}

type ReservationView struct {
	ID, Entitlement, Programme, Subject, Provider, TerminalID, Commitment, Status string
	Payout                                                                      address
	Amount, KeyVersion, AcceptBy, SettleBy, SettledAt                           int64
}

func GetProgramme(id string) ProgrammeView {
	p := mustProg(id)
	l := p.ledger
	return ProgrammeView{ID: p.id, Title: p.title, Service: p.service, Summary: p.summary, ActiveVersion: p.activeVersion,
		Sponsor: p.sponsor, Paused: p.paused, Closed: p.closed, F: l.F, U: l.U, E: l.E, R: l.R, P: l.P, X: l.X}
}

func GetVersion(prog, ver string) VersionView {
	v := mustVersion(prog, ver)
	return VersionView{Programme: v.programme, ID: v.id, Cycle: v.cycle, ProvidersCSV: v.providersCSV, Policy: v.policy,
		TermsDigest: v.digest, Reimb: v.reimb, UnitsPerClaim: v.unitsPerClaim, ClaimStart: v.claimStart, ClaimEnd: v.claimEnd,
		EntExpiry: v.entExpiry, AcceptWindow: v.acceptWindow, SettleGrace: v.settleGrace}
}

func GetEntitlement(id string) EntitlementView {
	e := mustEnt(id)
	return EntitlementView{ID: e.id, Programme: e.programme, Version: e.version, Subject: e.subject, Status: e.status,
		ReservationID: e.resID, Amount: e.amount, Expiry: e.expiry}
}

func GetReservation(id string) ReservationView {
	r := mustRes(id)
	return ReservationView{ID: r.id, Entitlement: r.entitlement, Programme: r.programme, Subject: r.subject, Provider: r.provider,
		TerminalID: r.terminalID, Commitment: r.commitment, Status: r.status, Payout: r.payout, Amount: r.amount,
		KeyVersion: r.keyVersion, AcceptBy: r.acceptBy, SettleBy: r.settleBy, SettledAt: r.settledAt}
}

// ClaimUnits returns the unit ids vested to a subject for a programme cycle ("" if none).
func ClaimUnits(programmeID, cycle, subject string) string {
	v, ok := get(&claims, programmeID+"|"+cycle+"|"+subject)
	if !ok {
		return ""
	}
	return v.(string)
}

// TotalLiabilities is the sum of U+E+R across all programmes (what the realm must hold).
func TotalLiabilities() int64 { return totalLiab }

func ProgrammeCount() int { return len(progList) }

func ListProgrammes(offset, limit int) []string {
	if limit > MaxPage || limit < 0 {
		limit = MaxPage
	}
	if offset < 0 || offset >= len(progList) {
		return []string{}
	}
	end := offset + limit
	if end > len(progList) {
		end = len(progList)
	}
	return append([]string{}, progList[offset:end]...)
}

// ---------- primitive query helpers (gnokey / RPC friendly) ----------

func i64(n int64) string { return strconv.FormatInt(n, 10) }

// AccountingCSV returns "F,U,E,R,P,X" in integer ugnot for a programme.
func AccountingCSV(id string) string {
	l := mustProg(id).ledger
	return strings.Join([]string{i64(l.F), i64(l.U), i64(l.E), i64(l.R), i64(l.P), i64(l.X)}, ",")
}

// EntitlementCSV returns "status,amount,expiry,version,reservationID".
func EntitlementCSV(id string) string {
	e := mustEnt(id)
	return strings.Join([]string{e.status, i64(e.amount), i64(e.expiry), e.version, e.resID}, ",")
}

// ReservationCSV returns "status,amount,acceptBy,settleBy,provider,terminal,keyVersion".
func ReservationCSV(id string) string {
	r := mustRes(id)
	return strings.Join([]string{r.status, i64(r.amount), i64(r.acceptBy), i64(r.settleBy), r.provider, r.terminalID, i64(r.keyVersion)}, ",")
}

// ---------- native Gnoweb views (public, bounded, escaped) ----------

func esc(s string) string {
	return strings.NewReplacer("<", "&lt;", ">", "&gt;", "[", "\\[", "]", "\\]", "`", "'", "|", "/", "\n", " ", "\r", " ", "*", "\\*", "_", "\\_", "#", "\\#").Replace(s)
}

func gnot(ugnot int64) string {
	w, f := ugnot/1_000_000, ugnot%1_000_000
	if f == 0 {
		return i64(w) + " GNOT"
	}
	fs := strconv.FormatInt(1_000_000+f, 10)[1:]
	return i64(w) + "." + strings.TrimRight(fs, "0") + " GNOT"
}

// Render serves: "" (index), "p/<programme>", "e/<entitlement>", "r/<reservation>".
func Render(path string) string {
	switch {
	case path == "":
		out := "# TESSERA kernel\n\nRead-only public view. Prototype, unaudited. The chain, not this page, is authoritative.\n\nProgrammes: " +
			strconv.Itoa(len(progList)) + "\n\n"
		for _, id := range ListProgrammes(0, 20) {
			out += "- [" + id + "](:p/" + id + ") — " + esc(mustProg(id).title) + "\n"
		}
		return out
	case strings.HasPrefix(path, "p/"):
		id := strings.TrimPrefix(path, "p/")
		v, ok := get(&programmes, id)
		if !ok {
			return "Programme not found."
		}
		p := v.(*programme)
		ver := mustVersion(id, p.activeVersion)
		l := p.ledger
		return "# " + esc(p.title) + "\n\nService: " + esc(p.service) + "\n\n" + esc(p.summary) + "\n\n" +
			"Sponsor: `" + p.sponsor.String() + "`\n\nActive version: `" + p.activeVersion + "` (terms digest `" + ver.digest + "`)\n\n" +
			"Reimbursement per unit: **" + gnot(ver.reimb) + "** (" + i64(ver.reimb) + " ugnot) — units per eligible subject: " + i64(ver.unitsPerClaim) + "\n\n" +
			"Issuance paused: " + strconv.FormatBool(p.paused) + " · closed: " + strconv.FormatBool(p.closed) + "\n\n## Accounting (ugnot)\n\n" +
			"| F funded | U unallocated | E vested | R reserved | P paid | X refunded |\n|---|---|---|---|---|---|\n| " +
			i64(l.F) + " | " + i64(l.U) + " | " + i64(l.E) + " | " + i64(l.R) + " | " + i64(l.P) + " | " + i64(l.X) + " |\n\n" +
			"Invariant F = U+E+R+P+X: " + strconv.FormatBool(l.F == l.U+l.E+l.R+l.P+l.X) + "\n"
	case strings.HasPrefix(path, "e/"):
		v, ok := get(&entitlements, strings.TrimPrefix(path, "e/"))
		if !ok {
			return "Entitlement not found."
		}
		e := v.(*entitlement)
		return "# Entitlement `" + e.id + "`\n\nStatus: **" + e.status + "** · amount " + gnot(e.amount) + " · original version `" + e.version +
			"` · expires " + i64(e.expiry) + "\n\nSubject (pseudonymous): `" + e.subject + "`\n"
	case strings.HasPrefix(path, "r/"):
		v, ok := get(&reservations, strings.TrimPrefix(path, "r/"))
		if !ok {
			return "Reservation not found."
		}
		r := v.(*reservation)
		return "# Reservation `" + r.id + "`\n\nStatus: **" + r.status + "** · amount " + gnot(r.amount) + " · provider `" + r.provider +
			"` · terminal `" + r.terminalID + "`\n\nAccept before " + i64(r.acceptBy) + " · settle before " + i64(r.settleBy) +
			"\n\nPayout address (frozen): `" + r.payout.String() + "`. No secret is stored on chain before redemption.\n"
	}
	return "Not found."
}

// DigestOf returns the immutable terms digest of a programme version (string, qeval friendly).
func DigestOf(prog, ver string) string { return mustVersion(prog, ver).digest }

// NextUnitID is the id the next claimed unit of a programme will receive.
func NextUnitID(prog string) string { return prog + ".u" + i64(mustProg(prog).unitSeq+1) }

func pad12(n int64) string {
	s := i64(n)
	for len(s) < 12 {
		s = "0" + s
	}
	return s
}

// ReservationRows pages a provider's reservations (oldest first, max 50) as newline-separated rows:
// id,entitlement,programme,terminal,keyVersion,commitment,amount,acceptBy,settleBy,status.
// Includes non-RESERVED rows so a terminal can reconcile released/settled ones. No secrets.
func ReservationRows(providerID string, offset, limit int) string {
	if limit <= 0 || limit > MaxPage {
		limit = MaxPage
	}
	n := int(provResSeq[providerID])
	if offset < 0 || offset >= n {
		return ""
	}
	rows := []string{}
	for i := offset; i < n && len(rows) < limit; i++ {
		id := resIndex.Get(providerID + "|" + pad12(int64(i+1)))
		if id == nil {
			continue
		}
		r := mustRes(id.(string))
		rows = append(rows, strings.Join([]string{r.id, r.entitlement, r.programme, r.terminalID, i64(r.keyVersion), r.commitment, i64(r.amount),
			i64(r.acceptBy), i64(r.settleBy), r.status}, ","))
	}
	return strings.Join(rows, "\n")
}

// ReservationCount is the number of reservations ever created for a provider.
func ReservationCount(providerID string) int { return int(provResSeq[providerID]) }

// VersionCSV returns "reimb,units,cycle,claimStart,claimEnd,entExpiry,acceptWindow,settleGrace,providers,policy,digest".
func VersionCSV(prog, ver string) string {
	v := mustVersion(prog, ver)
	return strings.Join([]string{i64(v.reimb), i64(v.unitsPerClaim), v.cycle, i64(v.claimStart), i64(v.claimEnd), i64(v.entExpiry),
		i64(v.acceptWindow), i64(v.settleGrace), strings.ReplaceAll(v.providersCSV, ",", "+"), v.policy, v.digest}, ",")
}

// TerminalCSV returns "keyVersion,active,pubkeyHex" ("" if unknown).
func TerminalCSV(providerID, terminalID string) string {
	v, ok := get(&terminals, providerID+"|"+terminalID)
	if !ok {
		return ""
	}
	t := v.(*terminal)
	return i64(t.keyVersion) + "," + strconv.FormatBool(t.active) + "," + hexOf(t.pub)
}

// ProviderCSV returns "payoutAddress,accepting" ("" if unknown).
func ProviderCSV(id string) string {
	v, ok := get(&providers, id)
	if !ok {
		return ""
	}
	p := v.(*provider)
	return p.payout.String() + "," + strconv.FormatBool(p.accepting)
}

func hexOf(b []byte) string {
	const h = "0123456789abcdef"
	out := make([]byte, 0, len(b)*2)
	for _, c := range b {
		out = append(out, h[c>>4], h[c&15])
	}
	return string(out)
}

// ActiveVersion is the version id new claims must name.
func ActiveVersion(programmeID string) string { return mustProg(programmeID).activeVersion }
