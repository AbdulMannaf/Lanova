package netinfo

import (
	"net/netip"
	"testing"
)

func TestIsHostAddress(t *testing.T) {
	for _, s := range []string{"127.0.0.1", "127.8.9.10", "::1", "::ffff:127.0.0.1"} {
		if !IsHostAddress(netip.MustParseAddr(s)) {
			t.Errorf("%s must be the host", s)
		}
	}
	// Every IPv4 of this machine counts as the host (multiple interfaces).
	ifs, _ := Interfaces()
	for _, i := range ifs {
		if !IsHostAddress(netip.MustParseAddr(i.IP)) {
			t.Errorf("interface address %s (%s) not recognised as the host", i.IP, i.Name)
		}
		if !IsHostAddress(netip.MustParseAddr("::ffff:" + i.IP)) {
			t.Errorf("IPv4-mapped %s not recognised", i.IP)
		}
	}
	// TEST-NET-3 is never assigned to a real interface.
	if IsHostAddress(netip.MustParseAddr("203.0.113.77")) {
		t.Error("foreign address treated as the host")
	}
}
