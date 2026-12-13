// Package consumer_b is a second, separately implemented consumer realm: it independently derives
// a summary and the conservation check from the kernel's public getters (no shared code with A
// beyond the kernel's own typed interface).
package consumer_b

import (
	"strconv"
	"strings"

	"gno.land/r/tessera/kernel/v1"
)

func itoa(n int64) string { return strconv.FormatInt(n, 10) }

// Conserves recomputes F == U+E+R+P+X from the kernel's published figures.
func Conserves(programme string) bool {
	p := kernel.GetProgramme(programme)
	return p.F == p.U+p.E+p.R+p.P+p.X
}

// Summary describes the programme and its unit.
func Summary(programme string) string {
	p := kernel.GetProgramme(programme)
	return p.Service + ": promised " + itoa(p.E+p.R) + "ugnot, available to allocate " + itoa(p.U) + "ugnot, paid " + itoa(p.P) + "ugnot"
}

func Render(path string) string {
	if strings.HasPrefix(path, "programme/") {
		id := strings.TrimPrefix(path, "programme/")
		ok := "conservation holds"
		if !Conserves(id) {
			ok = "CONSERVATION VIOLATED"
		}
		return "# Consumer B\n\n" + Summary(id) + "\n\n" + ok + "\n"
	}
	return "# TESSERA consumer B\n\nIndependently implemented read-only consumer.\n"
}
