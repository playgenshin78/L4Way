package controlclient

import (
	"strings"
	"testing"
)

func TestParseDefaultRouteInterfaces(t *testing.T) {
	routes := `Iface Destination Gateway Flags RefCnt Use Metric Mask MTU Window IRTT
ens5 00000000 0100000A 0003 0 0 100 00000000 0 0 0
docker0 000011AC 00000000 0001 0 0 0 0000FFFF 0 0 0
partial0 00000000 00000000 0001 0 0 0 000000FF 0 0 0
down0 00000000 00000000 0000 0 0 200 00000000 0 0 0
`
	interfaces := parseDefaultRouteInterfaces(strings.NewReader(routes))
	if _, exists := interfaces["ens5"]; !exists {
		t.Fatalf("default route interface missing: %+v", interfaces)
	}
	if _, exists := interfaces["docker0"]; exists {
		t.Fatalf("non-default route was selected: %+v", interfaces)
	}
	if _, exists := interfaces["partial0"]; exists {
		t.Fatalf("zero-destination non-default route was selected: %+v", interfaces)
	}
	if _, exists := interfaces["down0"]; exists {
		t.Fatalf("route without UP flag was selected: %+v", interfaces)
	}
}
