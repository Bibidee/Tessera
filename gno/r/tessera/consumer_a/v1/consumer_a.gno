// Package consumer_a is an independent read-only consumer realm. It copies nothing: every value
// is read live from the TESSERA kernel (cross-realm read) and rendered. Consumer A is the realm
// backing the main app's summary view.
package consumer_a

import (
	"strconv"
	"strings"

	"gno.land/r/tessera/kernel/v1"
)

// VerifyEntitlement returns a one-line verdict computed from live kernel state.
func VerifyEntitlement(id string) string {
	e := kernel.GetEntitlement(id)
	return e.ID + " " + e.Status + " " + strconv.FormatInt(e.Amount, 10) + "ugnot v=" + e.Version
}

func Render(path string) string {
	if strings.HasPrefix(path, "unit/") {
		return "# Consumer A\n\n" + VerifyEntitlement(strings.TrimPrefix(path, "unit/")) + "\n"
	}
	return "# TESSERA consumer A\n\nRead-only view of kernel state. Rights live in the kernel, not here.\n"
}
