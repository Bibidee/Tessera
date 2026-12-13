// Package codec implements the TESSERA canonical byte encoding.
//
// Layout of every signed message:
//
//	domain  : ASCII, written as u32-BE length + bytes
//	fields  : in fixed order, each either
//	          - string : u32-BE length + UTF-8/ASCII bytes
//	          - u64    : 8 bytes big-endian, value <= MaxInt64
//	          - bytes  : u32-BE length + raw bytes (fixed sizes checked by callers)
//
// There is no JSON, no locale handling and no floating point. The encoding is
// byte-for-byte mirrored by packages/codec in TypeScript; the shared golden
// vectors in packages/test-vectors pin both implementations.
package codec

import (
	"crypto/sha256"
	"encoding/hex"
)

const (
	MaxInt64     = 1<<63 - 1
	MaxFieldLen  = 1024
	DomainAuth   = "TESSERA-AUTH-V1"
	DomainVouch  = "TESSERA-VOUCHER-V1"
	DomainAccept = "TESSERA-ACCEPT-V1"
)

// Writer accumulates canonical bytes. It is a value type used within a single
// call; it is never stored in realm state.
type Writer struct {
	b []byte
}

// New starts a message with its ASCII domain.
func New(domain string) *Writer {
	w := &Writer{}
	w.Str(domain)
	return w
}

func (w *Writer) put32(n int) {
	w.b = append(w.b, byte(n>>24), byte(n>>16), byte(n>>8), byte(n))
}

// Str appends a length-prefixed string. Panics when longer than MaxFieldLen.
func (w *Writer) Str(s string) *Writer {
	if len(s) > MaxFieldLen {
		panic("BAD_FIELD: string too long")
	}
	w.put32(len(s))
	w.b = append(w.b, s...)
	return w
}

// Bytes appends length-prefixed raw bytes.
func (w *Writer) Bytes(p []byte) *Writer {
	if len(p) > MaxFieldLen {
		panic("BAD_FIELD: bytes too long")
	}
	w.put32(len(p))
	w.b = append(w.b, p...)
	return w
}

// U64 appends an unsigned 64-bit big-endian integer. Negative values panic.
func (w *Writer) U64(n int64) *Writer {
	if n < 0 {
		panic("BAD_FIELD: negative number")
	}
	u := uint64(n)
	w.b = append(w.b,
		byte(u>>56), byte(u>>48), byte(u>>40), byte(u>>32),
		byte(u>>24), byte(u>>16), byte(u>>8), byte(u))
	return w
}

// Out returns a copy of the accumulated bytes.
func (w *Writer) Out() []byte {
	out := make([]byte, len(w.b))
	copy(out, w.b)
	return out
}

// Digest returns the lowercase hex SHA-256 of the accumulated bytes.
func (w *Writer) Digest() string {
	return Sha256Hex(w.b)
}

// Sha256Hex returns lowercase hex SHA-256.
func Sha256Hex(p []byte) string {
	h := sha256.Sum256(p)
	return hex.EncodeToString(h[:])
}

// DecodeHex strictly decodes lowercase hex of exactly wantLen bytes.
func DecodeHex(s string, wantLen int) []byte {
	if len(s) != wantLen*2 {
		panic("BAD_FIELD: hex length")
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			panic("BAD_FIELD: hex must be lowercase")
		}
	}
	p, err := hex.DecodeString(s)
	if err != nil {
		panic("BAD_FIELD: hex")
	}
	return p
}

// IsID reports whether s is a canonical ASCII identifier: 1..64 bytes of
// [a-z0-9._-]. Used for programme/cycle/provider identifiers in signed bytes.
func IsID(s string) bool {
	if len(s) == 0 || len(s) > 64 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		ok := (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '.' || c == '_' || c == '-'
		if !ok {
			return false
		}
	}
	return true
}

// ClaimAuth is the beneficiary's signed allocation authorisation.
type ClaimAuth struct {
	ChainID, KernelPath                     string
	ProgrammeID, VersionID, CycleID, Subject string
	Pubkey, TermsDigest, Nonce              []byte
	ExpiresAt                               int64
}

// EncodeClaim returns the exact bytes the beneficiary signs.
func EncodeClaim(a ClaimAuth) []byte {
	mustIDs(a.ProgrammeID, a.VersionID, a.CycleID, a.Subject)
	if len(a.Pubkey) != 32 || len(a.TermsDigest) != 32 || len(a.Nonce) < 16 || len(a.Nonce) > 32 {
		panic("BAD_FIELD: claim byte lengths")
	}
	return New(DomainAuth).Str("CLAIM").Str(a.ChainID).Str(a.KernelPath).
		Str(a.ProgrammeID).Str(a.VersionID).Str(a.CycleID).Str(a.Subject).
		Bytes(a.Pubkey).Bytes(a.TermsDigest).Bytes(a.Nonce).U64(a.ExpiresAt).Out()
}

// ReserveAuth is the beneficiary's signed reservation authorisation.
type ReserveAuth struct {
	ChainID, KernelPath                                     string
	EntitlementID, OriginalVersion, Subject, ProviderID, TerminalID string
	TerminalKeyVersion, Amount, AcceptBy, SettleBy           int64
	Commitment, TermsDigest, Nonce                          []byte
	ExpiresAt                                               int64
}

// EncodeReserve returns the exact bytes the beneficiary signs.
func EncodeReserve(a ReserveAuth) []byte {
	mustIDs(a.EntitlementID, a.OriginalVersion, a.Subject, a.ProviderID, a.TerminalID)
	if len(a.Commitment) != 32 || len(a.TermsDigest) != 32 || len(a.Nonce) < 16 || len(a.Nonce) > 32 {
		panic("BAD_FIELD: reserve byte lengths")
	}
	return New(DomainAuth).Str("RESERVE").Str(a.ChainID).Str(a.KernelPath).
		Str(a.EntitlementID).Str(a.OriginalVersion).Str(a.Subject).Str(a.ProviderID).Str(a.TerminalID).
		U64(a.TerminalKeyVersion).U64(a.Amount).U64(a.AcceptBy).U64(a.SettleBy).
		Bytes(a.Commitment).Bytes(a.TermsDigest).Bytes(a.Nonce).U64(a.ExpiresAt).Out()
}

func mustIDs(ids ...string) {
	for _, s := range ids {
		if !IsID(s) {
			panic("BAD_FIELD: id")
		}
	}
}

const (
	DomainTerminal = "TESSERA-TERMINAL-V1"
	DomainTerms    = "TESSERA-TERMS-V1"
)

// SubjectID derives the scoped beneficiary subject id from an Ed25519 public key.
func SubjectID(pub []byte) string {
	if len(pub) != 32 {
		panic("BAD_FIELD: pubkey length")
	}
	return "s-" + Sha256Hex(pub)[:32]
}

// VoucherCommit = SHA256(canonical(DomainVouch, chain, kernel, programme, entitlement, provider, terminal, ref, secret)).
func VoucherCommit(chainID, kernel, programme, entitlement, provider, terminal, ref string, secret []byte) string {
	if len(secret) != 32 {
		panic("INVALID_COMMITMENT: secret must be 32 bytes")
	}
	return New(DomainVouch).Str(chainID).Str(kernel).Str(programme).Str(entitlement).
		Str(provider).Str(terminal).Str(ref).Bytes(secret).Digest()
}

// EncodeAccept builds the bytes a terminal signs when accepting a voucher.
// acceptedLocal is an untrusted device assertion and is never used for chain deadlines.
func EncodeAccept(chainID, kernel, reservationID string, commitment []byte, terminalID string, keyVersion int64,
	providerID string, amount, acceptBy, settleBy, acceptedLocal int64, acceptNonce []byte) []byte {
	if len(commitment) != 32 || len(acceptNonce) < 8 || len(acceptNonce) > 32 {
		panic("BAD_FIELD: accept byte lengths")
	}
	return New(DomainAccept).Str(chainID).Str(kernel).Str(reservationID).Bytes(commitment).Str(terminalID).
		U64(keyVersion).Str(providerID).U64(amount).U64(acceptBy).U64(settleBy).U64(acceptedLocal).Bytes(acceptNonce).Out()
}

// EncodeTerminalPoP builds the proof-of-possession message a terminal key signs at registration.
func EncodeTerminalPoP(chainID, kernel, providerID, terminalID string, keyVersion int64, pub []byte) []byte {
	if len(pub) != 32 {
		panic("BAD_FIELD: pubkey length")
	}
	return New(DomainTerminal).Str(chainID).Str(kernel).Str(providerID).Str(terminalID).U64(keyVersion).Bytes(pub).Out()
}

// TermsDigest is the digest of a programme version's immutable economic terms.
func TermsDigest(programme, version string, reimb, unitsPerClaim int64, cycle string, claimStart, claimEnd, entExpiry,
	acceptWindow, settleGrace int64, providersCSV, policy string) string {
	return New(DomainTerms).Str(programme).Str(version).U64(reimb).U64(unitsPerClaim).Str(cycle).
		U64(claimStart).U64(claimEnd).U64(entExpiry).U64(acceptWindow).U64(settleGrace).Str(providersCSV).Str(policy).Digest()
}
