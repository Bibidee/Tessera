package codec

import "testing"

func TestEncodeLayout(t *testing.T) {
	out := New("AB").Str("c").U64(258).Out()
	want := "00000002" + "4142" + "00000001" + "63" + "0000000000000102"
	got := ""
	const hx = "0123456789abcdef"
	for _, c := range out {
		got += string(hx[c>>4]) + string(hx[c&15])
	}
	if got != want {
		t.Fatalf("layout mismatch got %s want %s", got, want)
	}
}

func TestNegativePanics(t *testing.T) {
	defer func() {
		if recover() == nil {
			t.Fatal("expected panic")
		}
	}()
	New("X").U64(-1)
}

func TestDecodeHexStrict(t *testing.T) {
	if len(DecodeHex("00ff", 2)) != 2 {
		t.Fatal("len")
	}
	for _, bad := range []string{"00FF", "00f", "00ffzz"} {
		func() {
			defer func() {
				if recover() == nil {
					t.Fatalf("expected panic for %q", bad)
				}
			}()
			DecodeHex(bad, 2)
		}()
	}
}

func TestIsID(t *testing.T) {
	if !IsID("campus-1.cycle_2") || IsID("") || IsID("Upper") || IsID("a b") {
		t.Fatal("IsID")
	}
}
