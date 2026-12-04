// Package netinfo discovers the addresses the web server is reachable on and
// classifies client addresses as local-network or not.
package netinfo

import (
	"context"
	"fmt"
	"net"
	"net/netip"
	"slices"
	"sort"
	"time"
)

// Interface is one IPv4 address on a network adapter.
type Interface struct {
	Name     string `json:"name"`
	IP       string `json:"ip"`
	Loopback bool   `json:"loopback"`
	// LinkLocal marks 169.254.x.x (APIPA) addresses, usually not useful for clients.
	LinkLocal bool `json:"linkLocal"`
}

// Address is a URL the server can be opened with. Kind matches the frontend
// ServerAddress.kind: "localhost" (this computer only) or "ipv4" (network).
type Address struct {
	Label     string `json:"label"`
	URL       string `json:"url"`
	Kind      string `json:"kind"`
	IP        string `json:"ip"`
	Port      int    `json:"port"`
	Interface string `json:"interface,omitempty"`
}

// Interfaces lists IPv4 addresses of every interface that is up.
func Interfaces() ([]Interface, error) {
	ifs, err := net.Interfaces()
	if err != nil {
		return nil, err
	}
	var out []Interface
	for _, ifc := range ifs {
		if ifc.Flags&net.FlagUp == 0 {
			continue
		}
		addrs, err := ifc.Addrs()
		if err != nil {
			continue
		}
		for _, a := range addrs {
			ipn, ok := a.(*net.IPNet)
			if !ok || ipn.IP.To4() == nil {
				continue
			}
			ip := ipn.IP.To4()
			out = append(out, Interface{Name: ifc.Name, IP: ip.String(), Loopback: ip.IsLoopback(), LinkLocal: ip.IsLinkLocalUnicast()})
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return rank(out[i]) < rank(out[j]) })
	return out, nil
}

// rank orders common LAN ranges first (192.168 → 10 → 172.16), APIPA last.
func rank(i Interface) int {
	ip, _ := netip.ParseAddr(i.IP)
	switch {
	case i.Loopback:
		return 0
	case i.LinkLocal:
		return 9
	case netip.MustParsePrefix("192.168.0.0/16").Contains(ip):
		return 1
	case netip.MustParsePrefix("10.0.0.0/8").Contains(ip):
		return 2
	case ip.IsPrivate():
		return 3
	}
	return 5
}

// Addresses returns localhost URLs followed by one URL per network IPv4 address
// the server is listening on. binds empty = all interfaces.
func Addresses(port int, binds []string) []Address {
	out := []Address{
		{Label: "Local", URL: fmt.Sprintf("http://localhost:%d", port), Kind: "localhost", IP: "localhost", Port: port},
		{Label: "Loopback", URL: fmt.Sprintf("http://127.0.0.1:%d", port), Kind: "localhost", IP: "127.0.0.1", Port: port},
	}
	ifs, _ := Interfaces()
	for _, i := range ifs {
		if i.Loopback {
			continue
		}
		if len(binds) > 0 && !slices.Contains(binds, i.IP) {
			continue
		}
		out = append(out, Address{Label: "Network", URL: fmt.Sprintf("http://%s:%d", i.IP, port), Kind: "ipv4", IP: i.IP, Port: port, Interface: i.Name})
	}
	return out
}

// IsLocalNetwork reports whether a client IP may use the server: loopback,
// private ranges (RFC 1918 / ULA) or link-local. Public addresses are refused
// because this version is restricted to localhost and the LAN.
func IsLocalNetwork(ip netip.Addr) bool {
	ip = ip.Unmap()
	return ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast()
}

// Watch calls fn whenever the set of IPv4 addresses changes, polling at the
// given interval (Go has no portable interface-change notification; polling
// net.Interfaces every few seconds is cheap). It returns when ctx ends.
func Watch(ctx context.Context, every time.Duration, fn func([]Interface)) {
	last := fingerprint()
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			if fp := fingerprint(); fp != last {
				last = fp
				ifs, _ := Interfaces()
				fn(ifs)
			}
		}
	}
}

func fingerprint() string {
	ifs, _ := Interfaces()
	s := ""
	for _, i := range ifs {
		s += i.Name + "=" + i.IP + ";"
	}
	return s
}

// IsHostAddress reports whether ip belongs to this computer: loopback, or any
// address (IPv4 or IPv6) assigned to any network interface, whether or not the
// server listens on it. Used for ServerInfo.client.isHost ("This Device").
func IsHostAddress(ip netip.Addr) bool {
	ip = ip.Unmap()
	if !ip.IsValid() {
		return false
	}
	if ip.IsLoopback() {
		return true
	}
	addrs, err := net.InterfaceAddrs()
	if err != nil {
		return false
	}
	for _, a := range addrs {
		var p netip.Addr
		switch v := a.(type) {
		case *net.IPNet:
			p, _ = netip.AddrFromSlice(v.IP)
		case *net.IPAddr:
			p, _ = netip.AddrFromSlice(v.IP)
		}
		if p.Unmap().WithZone("") == ip.WithZone("") {
			return true
		}
	}
	return false
}
