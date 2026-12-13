package consumer_b

import (
	"chain"
	"strings"
	"testing"
	"time"

	"gno.land/p/nt/testutils/v0"
	"gno.land/r/tessera/evidence/v1"
	"gno.land/r/tessera/kernel/v1"
)

func TestCrossRealmReadOfLiveKernel(cur realm, t *testing.T) {
	ctx := testing.GetContext()
	ctx.Time = time.Unix(1_000_000, 0)
	testing.SetContext(ctx)
	issuer, prov, sponsor := testutils.TestAddress("i"), testutils.TestAddress("p"), testutils.TestAddress("s")
	testing.SetRealm(testing.NewUserRealm(issuer))
	evidence.RegisterIssuer(cross(cur), "iss", "Issuer", "k")
	testing.SetRealm(testing.NewUserRealm(prov))
	kernel.RegisterProvider(cross(cur), "prov", "Provider", testutils.TestAddress("payout"))
	testing.SetRealm(testing.NewUserRealm(sponsor))
	kernel.CreateProgramme(cross(cur), "p1", "Title", "ride", "s", 2_500_000, 3, "c1", 900_000, 2_000_000, 3_000_000, 1000, 1000, "prov", "iss:k")
	kernel.CreateProgramme(cross(cur), "p1b", "T2", "x", "s", 1, 1, "c1", 900_000, 2_000_000, 3_000_000, 1000, 1000, "prov", "iss:k")
	testing.IssueCoins(kernel_addr(), chain.Coins{{"ugnot", 10_000_000}})
	testing.SetOriginSend(chain.Coins{{"ugnot", 10_000_000}})
	kernel.Fund(cross(cur), "p1")

	if !Conserves("p1") {
		t.Fatal("conservation must hold on live kernel data")
	}
	s := Summary("p1")
	if !strings.Contains(s, "available to allocate 10000000ugnot") {
		t.Fatalf("summary reads live state: %s", s)
	}
	if !strings.Contains(Render("programme/p1"), "conservation holds") {
		t.Fatal("render")
	}
}

func kernel_addr() address { return chain.PackageAddress("gno.land/r/tessera/kernel/v1") }
