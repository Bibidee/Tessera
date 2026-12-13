package kernel

import (
	"strings"
	"testing"
)

func TestRenderEscapesAndBounded(cur realm, t *testing.T) {
	out := Render("")
	if !strings.Contains(out, "unaudited") {
		t.Fatal("index must carry the prototype disclosure")
	}
	if Render("p/does-not-exist") != "Programme not found." || Render("nope") != "Not found." {
		t.Fatal("unknown paths")
	}
	if strings.Contains(esc("<script>[x](y)`z`"), "<script>") {
		t.Fatal("html must be escaped")
	}
	if gnot(2_500_000) != "2.5 GNOT" || gnot(10_000_000) != "10 GNOT" || gnot(1) != "0.000001 GNOT" {
		t.Fatalf("gnot format %s %s %s", gnot(2_500_000), gnot(10_000_000), gnot(1))
	}
}
