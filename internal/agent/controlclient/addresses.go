package controlclient

import (
	"bufio"
	"io"
	"net"
	"net/netip"
	"os"
	"sort"
	"strconv"
	"strings"

	controlv1 "l4way.local/l4way/gen/control/v1"
)

func discoverObservedAddresses() []*controlv1.ObservedAddress {
	defaultRoutes := defaultRouteInterfaces()
	interfaces, err := net.Interfaces()
	if err != nil {
		return nil
	}
	result := make([]*controlv1.ObservedAddress, 0)
	seen := make(map[string]struct{})
	for _, networkInterface := range interfaces {
		if networkInterface.Flags&net.FlagUp == 0 {
			continue
		}
		addresses, err := networkInterface.Addrs()
		if err != nil {
			continue
		}
		for _, raw := range addresses {
			prefix, err := netip.ParsePrefix(raw.String())
			if err != nil {
				continue
			}
			address := prefix.Addr().Unmap()
			if !address.Is4() || address.IsUnspecified() || address.IsLoopback() || address.IsLinkLocalUnicast() || address.IsMulticast() {
				continue
			}
			key := networkInterface.Name + "\x00" + address.String()
			if _, exists := seen[key]; exists {
				continue
			}
			seen[key] = struct{}{}
			scope := "public"
			if address.IsPrivate() {
				scope = "private"
			}
			_, defaultRoute := defaultRoutes[networkInterface.Name]
			result = append(result, &controlv1.ObservedAddress{
				Address: address.String(), InterfaceName: networkInterface.Name, Scope: scope, DefaultRoute: defaultRoute,
			})
		}
	}
	sort.Slice(result, func(i, j int) bool {
		if result[i].InterfaceName == result[j].InterfaceName {
			return result[i].Address < result[j].Address
		}
		return result[i].InterfaceName < result[j].InterfaceName
	})
	return result
}

// defaultRouteInterfaces identifies the host-facing interface without shelling
// out or making a probe connection. L4Way Agent is Linux-only, and the kernel
// route table is available even on minimal distributions.
func defaultRouteInterfaces() map[string]struct{} {
	result := make(map[string]struct{})
	file, err := os.Open("/proc/net/route")
	if err != nil {
		return result
	}
	defer file.Close()
	return parseDefaultRouteInterfaces(file)
}

func parseDefaultRouteInterfaces(reader io.Reader) map[string]struct{} {
	scanner := bufio.NewScanner(reader)
	result := make(map[string]struct{})
	for scanner.Scan() {
		fields := strings.Fields(scanner.Text())
		// Destination and mask must both be zero. A route such as 0.0.0.0/8
		// also has a zero destination but is not a default route.
		if len(fields) < 8 || fields[1] != "00000000" || fields[7] != "00000000" {
			continue
		}
		flags, err := strconv.ParseUint(fields[3], 16, 32)
		if err == nil && flags&1 != 0 {
			result[fields[0]] = struct{}{}
		}
	}
	return result
}
